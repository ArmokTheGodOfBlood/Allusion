import { action, computed, makeObservable, observable } from 'mobx';

import { reaction } from 'mobx';
import { DataStorage } from '../../api/data-storage';
import { generateId, ID } from '../../api/id';
import { ROOT_TAG_ID, TagDTO } from '../../api/tag';
import { ClientFile } from '../entities/File';
import { ClientTagSearchCriteria } from '../entities/SearchCriteria';
import { ClientTag } from '../entities/Tag';
import RootStore from './RootStore';

/**
 * Based on https://mobx.js.org/best/store.html
 */
class TagStore {
  private readonly backend: DataStorage;
  private readonly rootStore: RootStore;

  /** A lookup map to speedup finding entities */
  private readonly tagGraph = observable(new Map<ID, ClientTag>());

  constructor(backend: DataStorage, rootStore: RootStore) {
    this.backend = backend;
    this.rootStore = rootStore;

    
    makeObservable(this);

    reaction(
      () => this.changedTag,
      (tag) => {
        if (tag) {
          this.updateCopiesData(tag);
          this.changedTag = null;
        }
      }
    );
  }

  async init(): Promise<void> {
    try {
      const fetchedTags = await this.backend.fetchTags();
      this.createTagGraph(fetchedTags);
      
    } catch (err) {
      console.log('Could not load tags', err);
    }
  }

  @action.bound initializeFileCounts(files: ClientFile[]): void {
    for (const file of files) {
      for (const fileTag of file.tags) {
        fileTag.incrementFileCount();
      }
    }
  }

  @action get(tag: ID): ClientTag | undefined {
    return this.tagGraph.get(tag);
  }

  @computed get root(): ClientTag {
    const root = this.tagGraph.get(ROOT_TAG_ID);
    if (!root) {
      throw new Error('Root tag not found. This should not happen!');
    }
    return root;
  }

  @computed get tagList(): readonly ClientTag[] {
    const tags = Array.from(this.root.getSubTree()).slice(1);
    const included = new Set(tags.map((tag) => tag.id));
    for (const tag of this.tagGraph.values()) {
      if (tag.id !== ROOT_TAG_ID && !included.has(tag.id)) tags.push(tag);
    }
    return tags;
  }

  @computed get count(): number {
    return this.tagList.length;
  }

  @computed get isEmpty(): boolean {
    return this.count === 0;
  }

  @action findFlatTagListIndex(target: ClientTag): number | undefined {
    const index = this.tagList.indexOf(target);
    return index > -1 ? index : undefined;
  }

  @action isSelected(tag: ClientTag): boolean {
    return this.rootStore.uiStore.tagSelection.has(tag);
  }

  isSearched(tag: ClientTag): boolean {
    return this.rootStore.uiStore.searchCriteriaList.some(
      (c) => c instanceof ClientTagSearchCriteria && c.value === tag.id,
    );
  }

  @action.bound async create(parent: ClientTag, tagName: string): Promise<ClientTag> {
    const elementId = generateId();
    const tag = new ClientTag(this, elementId, elementId, tagName, new Date(), '', false);
    this.tagGraph.set(tag.id, tag);
    tag.addParent(parent);
    await this.backend.createTag(tag.serialize());
    return tag;
  }
  @action.bound tryGetTag_ByName(tagName: string) : ClientTag | null {
    const existingTag = Array.from(this.tagGraph.values()).find(
      t => t.name.toLowerCase() === tagName.toLowerCase()
    );    
    if (existingTag) {
      return existingTag;
    }
    return null;
  }

  @observable changedTag: ClientTag | null = null;
  
  @action.bound notifyTagChanged(tag: ClientTag) {
    this.changedTag = tag;
  }
  @action.bound updateCopiesData(updatedTag: ClientTag) {
    const existingTags = Array.from(this.tagGraph.values()).filter(
      t => t.tagId === updatedTag.tagId
    );
  
    existingTags.forEach(existingTag => {
      existingTag.name = updatedTag.name;
      existingTag.color = updatedTag.color;
    });
  }

  @action findByName(name: string): ClientTag | undefined {
    return this.tagList.find((t) => t.name === name && t.id === t.tagId);
  }


  @action.bound async delete(tag: ClientTag): Promise<void> {
    if (tag.id === ROOT_TAG_ID) return;
    const {
      rootStore: { uiStore, fileStore },
      tagGraph,
    } = this;
    for (const child of [...tag.subTags]) {
      child.removeParent(tag);
      if (child.parents.length === 0) child.addParent(this.root);
    }
    for (const parent of [...tag.parents]) tag.removeParent(parent);
    tag.dispose();
    tagGraph.delete(tag.id);
    uiStore.deselectTag(tag);
    await this.backend.removeTags([tag.id]);
    fileStore.refetch();
  }

  @action.bound async deleteTags(tags: ClientTag[]): Promise<void> {
    const { tagGraph } = this;
    for (const tag of tags) {
      if (tag.id !== ROOT_TAG_ID && tagGraph.has(tag.id)) await this.delete(tag);
    }
  }

  @action.bound async merge(tagToBeRemoved: ClientTag, tagToMergeWith: ClientTag): Promise<void> {
    if (tagToMergeWith.isAncestor(tagToBeRemoved)) {
      throw new Error('Cannot merge a tag into one of its descendants.');
    }
    this.rootStore.uiStore.deselectTag(tagToBeRemoved);
    for (const parent of [...tagToBeRemoved.parents]) {
      tagToBeRemoved.removeParent(parent);
      tagToMergeWith.addParent(parent);
    }
    for (const child of [...tagToBeRemoved.subTags]) {
      child.removeParent(tagToBeRemoved);
      child.addParent(tagToMergeWith);
    }
    tagToBeRemoved.dispose();
    this.tagGraph.delete(tagToBeRemoved.id);
    await this.backend.mergeTags(tagToBeRemoved.id, tagToMergeWith.id);
    this.rootStore.fileStore.refetch();
  }

  @action.bound refetchFiles(): void {
    this.rootStore.fileStore.refetch();
  }

  save(tag: TagDTO): void {
    this.backend.saveTag(tag);
  }

  @action private createTagGraph(backendTags: TagDTO[]) {
    // Create tags
    for (const { id, tagId, name, dateAdded, color, isHidden } of backendTags) {
      // Create entity and set properties
      // We have to do this because JavaScript does not allow multiple constructor.
      const tag = new ClientTag(this, id, tagId, name, dateAdded, color, isHidden);
      // Add to index
      this.tagGraph.set(tag.id, tag);
    }

    // Load graph edges. Older databases only stored child IDs on the parent.
    for (const dto of backendTags) {
      const child = this.get(dto.id);
      for (const parentId of dto.parentIds ?? []) {
        const parent = this.get(parentId);
        if (child && parent) child.addParent(parent);
      }
      const parent = this.get(dto.id);
      for (const childId of dto.subTags ?? []) {
        const subTag = this.get(childId);
        if (subTag && parent) subTag.addParent(parent);
      }
    }
    for (const tag of this.tagGraph.values()) {
      if (tag.id !== ROOT_TAG_ID && tag.parents.length === 0) tag.addParent(this.root);
    }
  }
}

export default TagStore;
