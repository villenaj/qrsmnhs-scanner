import { useSyncExternalStore } from 'react';
import { createScanQueue, type QueueState } from './queue';
import { storage } from './storage';

// The app's one offline queue, kept in the same storage as the session so it
// survives restarts.
export const scanQueue = createScanQueue({ store: storage });

export function useScanQueue(): QueueState {
  return useSyncExternalStore(scanQueue.subscribe, scanQueue.getState, scanQueue.getState);
}
