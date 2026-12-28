import { IReactionDisposer, action, computed, makeObservable, observable, reaction } from 'mobx';

import { ID } from '../../api/id';
import { ROOT_TAG_ID, TagDTO } from '../../api/tag';
import TagStore from '../stores/TagStore';

const lightenColor = (color: string, depth: number): string => {
  const match = /^#([\da-f]{3}|[\da-f]{6})$/i.exec(color);
  if (!match) return color;

  const source =
    match[1].length === 3
      ? match[1]
          .split('')
          .map((digit) => digit + digit)
          .join('')
      : match[1];
  const lightenAmount = 1 - Math.pow(0.85, depth);
  const channels = [0, 2, 4].map((offset) => parseInt(source.slice(offset, offset + 2), 16));
  return `#${channels
    .map((channel) =>
      Math.round(channel + (255 - channel) * lightenAmount)
        .toString(16)
        .padStart(2, '0'),
    )
    .join('')}`;
};

/**
 * A Tag as it is stored in the Client.
 * It is stored in a MobX store, which can observe changed made to it and subsequently
 * update the entity in the backend.
 */
export class ClientTag {
  private store: TagStore;
  private saveHandler: IReactionDisposer;

  readonly id: ID;
  tagId: ID;
  readonly dateAdded: Date;
  @observable name: string;
  @observable color: string;
  @observable isHidden: boolean;
  parents = observable<ClientTag>([]);
  subTags = observable<ClientTag>([]);
  // icon, (fileCount?)

  /** The amount of files that has this tag assigned to it
   * TODO: would be nice to have the amount of files assigned to any of this tag's subtags too,
   * but we can't simply sum them, since there might be duplicates.
   * We'd need a Set of file-ids on every tag, and maintain them when a tag's parent changes.
   */
  @observable fileCount: number;

  constructor(
    store: TagStore,
    id: ID,
    tagId: ID,
    name: string,
    dateAdded: Date,
    color: string,
    isHidden: boolean,
  ) {
    this.store = store;
    this.id = id;
    this.tagId = tagId;
    this.dateAdded = dateAdded;
    this.name = name;
    this.color = color;
    this.fileCount = 0;
    this.isHidden = isHidden;

    // observe all changes to observable fields
    this.saveHandler = reaction(
      // We need to explicitly define which values this reaction should react to
      () => this.serialize(),
      // Then update the entity in the database
      (tag) => {
        this.store.save(tag);
      },
      { delay: 500 },
    );

    makeObservable(this);
  }

  /** Get actual tag objects based on the IDs retrieved from the backend */
  @computed get parent(): ClientTag {
    return this.parents[0] ?? (this.id === ROOT_TAG_ID ? this : this.store.root);
  }

  /** Returns this tag and all of its sub-tags ordered depth-first */
  @action getSubTree(): Generator<ClientTag> {
    function* tree(tag: ClientTag, visited: Set<ID>): Generator<ClientTag> {
      if (visited.has(tag.id)) return;
      visited.add(tag.id);
      yield tag;
      for (const subTag of tag.subTags) {
        yield* tree(subTag, visited);
      }
    }
    return tree(this, new Set<ID>());
  }

  /** Returns this tag and all its ancestors (excluding root tag). */
  @action getAncestors(): Generator<ClientTag> {
    function* ancestors(tag: ClientTag, visited: Set<ID>): Generator<ClientTag> {
      if (tag.id === ROOT_TAG_ID || visited.has(tag.id)) return;
      visited.add(tag.id);
      yield tag;
      for (const parent of tag.parents) yield* ancestors(parent, visited);
    }
    return ancestors(this, new Set<ID>());
  }

  /** Returns the tags up the hierarchy from this tag, excluding the root tag */
  @computed get path(): string[] {
    if (this.id === ROOT_TAG_ID) return [];
    return [...this.parent.path, this.name];
  }

  get isSelected(): boolean {
    return this.store.isSelected(this);
  }

  @computed get viewColor(): string {
    if (this.color && this.color !== 'inherit') {
      return this.color;
    }

    const visited = new Set<ID>([this.id]);
    let parents = this.parents.map((tag) => ({ tag, depth: 1 }));
    while (parents.length > 0) {
      const nextParents: Array<{ tag: ClientTag; depth: number }> = [];
      for (const { tag, depth } of parents) {
        if (visited.has(tag.id)) continue;
        visited.add(tag.id);
        if (tag.color && tag.color !== 'inherit') {
          return lightenColor(tag.color, depth);
        }
        nextParents.push(...tag.parents.map((parent) => ({ tag: parent, depth: depth + 1 })));
      }
      parents = nextParents;
    }
    return this.color;
  }

  @computed get isSearched(): boolean {
    return this.store.isSearched(this);
  }

  /**
   * Returns true if tag is an ancestor of this tag.
   * @param tag possible ancestor node
   */
  @action isAncestor(tag: ClientTag): boolean {
    if (this === tag) {
      return false;
    }
    for (const ancestor of this.getAncestors()) {
      if (ancestor === tag) {
        return true;
      }
    }
    return false;
  }

  @action setParent(parent: ClientTag): void {
    if (this.id === ROOT_TAG_ID) return;
    this.addParent(parent);
  }

  @action.bound addParent(parent: ClientTag, at = -1): boolean {
    if (parent === this || parent.tagId === this.tagId || parent.isAncestor(this)) return false;
    if (this.parents.includes(parent)) return true;
    if (at >= 0 && at < parent.subTags.length) parent.subTags.splice(at, 0, this);
    else parent.subTags.push(this);
    this.parents.push(parent);
    return true;
  }

  @action.bound removeParent(parent: ClientTag): void {
    this.parents.remove(parent);
    parent.subTags.remove(this);
  }

  @action.bound tryRename(name: string): void {
    this.name = name;

    if (this.tagId != this.id)
      this.store.notifyTagChanged(this);
    else {
      const existedTag = this.store.tryGetTag_ByName(name)
      if (existedTag != null)
      { 
        this.tagId = existedTag.id;
        this.setColor(existedTag.color);
        for (const subTag of existedTag.subTags) subTag.addParent(this);
        this.store.notifyTagChanged(this);
      }
    }
  }

  @action.bound setColor(color: string): void {
    const previousColor = this.color;
    this.color = color;
    this.store.notifyTagChanged(this);

    // Older versions copied a parent's color into its direct children. Convert
    // those matching child colors to inheritance so they can use the new tint.
    for (const subTag of this.subTags) {
      if (
        subTag.color &&
        subTag.color !== 'inherit' &&
        (subTag.color === previousColor || subTag.color === color)
      ) {
        subTag.setColor('inherit');
      }
    }
  }

  @action.bound insertSubTag(tag: ClientTag, at: number): boolean {
    if (this.tagId === tag.tagId || this.isAncestor(tag) || tag.id === ROOT_TAG_ID) {
      return false;
    }
    const currentIndex = this.subTags.indexOf(tag);
    if (currentIndex >= 0) {
      if (currentIndex !== at && at >= 0 && at <= this.subTags.length) {
        const newIndex = currentIndex < at ? at - 1 : at;
        this.subTags.remove(tag);
        this.subTags.splice(newIndex, 0, tag);
      }
    } else {
      return tag.addParent(this, at);
    }
    return true;
  }

  @action.bound incrementFileCount(amount = 1): void {
    this.fileCount += amount;
  }

  @action.bound decrementFileCount(amount = 1): void {
    this.fileCount -= amount;
  }

  @action.bound toggleHidden(): void {
    this.isHidden = !this.isHidden;
    this.store.refetchFiles();
  }

  serialize(): TagDTO {
    return {
      id: this.id,
      tagId: this.tagId,
      name: this.name,
      dateAdded: this.dateAdded,
      color: this.color,
      subTags: this.subTags.map((subTag) => subTag.id),
      parentIds: this.parents.map((parent) => parent.id),
      isHidden: this.isHidden,
    };
  }

  async delete(): Promise<void> {
    return this.store.delete(this);
  }

  dispose(): void {
    // clean up the observer
    this.saveHandler();
  }
}
