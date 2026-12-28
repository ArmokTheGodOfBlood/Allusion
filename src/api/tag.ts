import { ID } from './id';

export const ROOT_TAG_ID = 'root';

export type TagDTO = {
  id: ID;
  tagId: ID;
  name: string;
  dateAdded: Date;
  color: string;
  subTags: ID[];
  /** Tags that directly point to this tag. Missing in databases created before graph tags. */
  parentIds?: ID[];
  /** Whether any files with this tag should be hidden */
  isHidden: boolean;
};
