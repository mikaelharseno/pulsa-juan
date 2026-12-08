import { Href } from 'expo-router';

import { TreeResponse } from '../api/types';

/** Route after the last flow step: the "Cek nama" page when the tile checks the holder's name, else Konfirmasi. */
export function confirmRoute(segmentId: string, segment: TreeResponse['segment']): Href {
  return (segment.nameCheck ? `/segment/${segmentId}/name-check` : `/segment/${segmentId}/confirm`) as Href;
}
