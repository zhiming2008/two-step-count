/**
 * 账本数据钩子 —— UI 与 store 之间唯一的桥。
 * 页面组件不直接 import store，方便将来换实现或加缓存。
 */

import { useCallback, useEffect, useMemo, useState } from 'react';
import { CATEGORY_MIGRATION, type ImportBatch, type Tx } from '../core/types';
import { snapshotIndex, type JdOrderSnapshot } from '../core/enrich/snapshot';
import { store } from '../storage';

export interface CommitImportResult {
  added: number;
  skipped: number;
}

export interface LedgerState {
  txs: Tx[];
  batches: ImportBatch[];
  /** 京东订单快照索引（orderId → 快照），补备注自动填商品名用 */
  snapshotIndex: Map<string, JdOrderSnapshot>;
  loading: boolean;
  reload: () => Promise<void>;
  updateTx: (id: string, patch: Partial<Tx>) => Promise<void>;
  removeTx: (ids: string[]) => Promise<void>;
  addTxs: (txs: Tx[]) => Promise<void>;
  /** 导入账单：库级 + 文件内双重指纹去重，单次写入并记录批次 */
  commitImport: (txs: Tx[], batch: ImportBatch) => Promise<CommitImportResult>;
  clearAll: () => Promise<void>;
  reloadBatches: () => Promise<void>;
  removeBatch: (id: string) => Promise<number>;
  restoreBackup: (txs: Tx[], batches: ImportBatch[]) => Promise<void>;
  importSnapshots: (orders: JdOrderSnapshot[]) => Promise<void>;
  clearSnapshots: () => Promise<void>;
}

export function useLedger(): LedgerState {
  const [txs, setTxs] = useState<Tx[]>([]);
  const [batches, setBatches] = useState<ImportBatch[]>([]);
  const [snapIdx, setSnapIdx] = useState<Map<string, JdOrderSnapshot>>(new Map());
  const [loading, setLoading] = useState(true);

  const reload = useCallback(async () => {
    setLoading(true);
    const all = await store.list({ includeDropped: true });
    setTxs(all);
    setLoading(false);
  }, []);

  const reloadBatches = useCallback(async () => {
    setBatches(await store.listBatches());
  }, []);

  useEffect(() => {
    void store.init().then(async () => {
      const [all, batchList, snapList] = await Promise.all([
        store.list({ includeDropped: true }),
        store.listBatches(),
        store.listSnapshots(),
      ]);
      setTxs(all);
      setBatches(batchList);
      setSnapIdx(snapshotIndex(snapList));
      setLoading(false);
    });
  }, []);

  const updateTx = useCallback(async (id: string, patch: Partial<Tx>) => {
    await store.update(id, patch);
    setTxs((prev) => prev.map((t) => (t.id === id ? { ...t, ...patch } : t)));
  }, []);

  const removeTx = useCallback(async (ids: string[]) => {
    const set = new Set(ids);
    await store.remove(ids);
    setTxs((prev) => prev.filter((t) => !set.has(t.id)));
  }, []);

  const addTxs = useCallback(async (list: Tx[]) => {
    await store.putMany(list);
    setTxs((prev) => [...prev, ...list]);
  }, []);

  const commitImport = useCallback(
    async (list: Tx[], batch: ImportBatch): Promise<CommitImportResult> => {
      const seen = await store.knownFingerprints();
      const fresh: Tx[] = [];
      for (const tx of list) {
        if (seen.has(tx.fingerprint)) continue;
        seen.add(tx.fingerprint);
        fresh.push(tx);
      }

      const keptTotal = list.filter((t) => !t.dropped).length;
      const keptFresh = fresh.filter((t) => !t.dropped);
      const droppedFresh = fresh.length - keptFresh.length;

      if (fresh.length > 0) {
        await store.putMany(fresh);
        // 批次只记录"实际写入"的指纹 —— 撤销时不会误删更早批次已存在的重复项
        await store.addBatch({
          ...batch,
          keptRows: keptFresh.length,
          droppedRows: droppedFresh,
          fingerprints: fresh.map((t) => t.fingerprint),
        });
        const [all, batchList] = await Promise.all([
          store.list({ includeDropped: true }),
          store.listBatches(),
        ]);
        setTxs(all);
        setBatches(batchList);
      }

      const skipped = keptTotal > 0 ? keptTotal - keptFresh.length : list.length - fresh.length;
      return { added: keptFresh.length, skipped };
    },
    [],
  );

  const clearAll = useCallback(async () => {
    await store.clearAll();
    setTxs([]);
    setBatches([]);
  }, []);

  /**
   * 撤销一次导入：store 会按批次指纹删除对应流水，这里同步内存态。
   * @returns 实际删除的有效流水条数
   */
  const removeBatch = useCallback(async (id: string): Promise<number> => {
    const removed = await store.removeBatch(id);
    const [all, batchList] = await Promise.all([
      store.list({ includeDropped: true }),
      store.listBatches(),
    ]);
    setTxs(all);
    setBatches(batchList);
    return removed;
  }, []);

  /**
   * 从备份恢复：在事务内先清空再整体写入，失败时自动回滚保留原数据。
   */
  const restoreBackup = useCallback(
    async (newTxs: Tx[], newBatches: ImportBatch[]) => {
      const migrated = newTxs.map((tx) => {
        const next = tx.category ? CATEGORY_MIGRATION[tx.category] : undefined;
        return next ? { ...tx, category: next } : tx;
      });
      await store.replaceAll(migrated, newBatches);
      const [all, batchList] = await Promise.all([
        store.list({ includeDropped: true }),
        store.listBatches(),
      ]);
      setTxs(all);
      setBatches(batchList);
    },
    [],
  );

  /** 导入京东订单快照：覆盖合并（同 orderId 以新数据为准），不删旧单 */
  const importSnapshots = useCallback(async (orders: JdOrderSnapshot[]) => {
    await store.putSnapshots(orders);
    setSnapIdx(snapshotIndex(await store.listSnapshots()));
  }, []);

  const clearSnapshots = useCallback(async () => {
    await store.clearSnapshots();
    setSnapIdx(new Map());
  }, []);

  return useMemo(
    () => ({
      txs,
      batches,
      snapshotIndex: snapIdx,
      loading,
      reload,
      reloadBatches,
      updateTx,
      removeTx,
      addTxs,
      commitImport,
      clearAll,
      removeBatch,
      restoreBackup,
      importSnapshots,
      clearSnapshots,
    }),
    [
      txs,
      batches,
      snapIdx,
      loading,
      reload,
      reloadBatches,
      updateTx,
      removeTx,
      addTxs,
      commitImport,
      clearAll,
      removeBatch,
      restoreBackup,
      importSnapshots,
      clearSnapshots,
    ],
  );
}
