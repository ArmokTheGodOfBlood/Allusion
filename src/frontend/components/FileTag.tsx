import { observer } from 'mobx-react-lite';
import React, { useCallback, useState } from 'react';

import { Row } from 'widgets';
import { IconSet } from 'widgets/icons';
import { Menu, useContextMenu } from 'widgets/menus';
import { FileTagMenuItems } from '../containers/ContentView/menu-items';
import { useStore } from '../contexts/StoreContext';
import { ClientFile } from '../entities/File';
import { ClientTag } from '../entities/Tag';
import { TagSelector } from './TagSelector';

interface IFileTagProp {
  file: ClientFile;
}

const FileTags = observer(({ file }: IFileTagProp) => {
  const { tagStore } = useStore();
  const [importance, setImportance] = useState('');
  const tagImportance = new Map(file.tagImportance.entries());

  const renderCreateOption = useCallback(
    (tagName: string, resetTextBox: () => void) => (
      <Row
        id="file-tags-create-option"
        key="create"
        value={`Create tag "${tagName}"`}
        icon={IconSet.TAG_ADD}
        onClick={async () => {
          if (tagName.trim() == "")
            return;
          const tag = await tagStore.create(tagStore.root, tagName);
          file.addTag(tag, importance || undefined);
          resetTextBox();
        }}
      />
    ),
    [file, importance, tagStore],
  );

  const show = useContextMenu();
  const handleTagContextMenu = useCallback(
    (event: React.MouseEvent<HTMLElement>, tag: ClientTag) => {
      event.stopPropagation();
      show(
        event.clientX,
        event.clientY,
        <Menu>
          <FileTagMenuItems file={file} tag={tag} />
        </Menu>,
      );
    },
    [file, show],
  );

  return (
    <TagSelector
      disabled={file.isBroken}
      selection={Array.from(file.tags)}
      onClear={file.clearTags}
      onDeselect={file.removeTag}
      onSelect={(tag) => file.addTag(tag, importance || undefined)}
      inlineInputAccessory={
        <input
          type="text"
          value={importance}
          aria-label="Tag importance"
          placeholder="Importance"
          className="input"
          style={{ width: '7rem', flex: '0 0 7rem', margin: '0.125rem' }}
          onChange={(event) => setImportance(event.target.value)}
          onClick={(event) => event.stopPropagation()}
          onKeyDown={(event) => event.stopPropagation()}
        />
      }
      getImportance={(tag) => tagImportance.get(tag.id)}
      renderCreateOption={renderCreateOption}
      showTagContextMenu={handleTagContextMenu}
      multiline
    />
  );
});

export default FileTags;
