/**
 * 第二步：逐条补备注。
 *
 * 队列 = 范围内流水按时间正序（已处理的也留在队列里），
 * 所以"上一条 / 下一条"永远是时间上紧邻的两笔，回想上下文才成立。
 * 正常操作只会停在未处理的条目上：保存/跳过/删除后游标自动跳到下一个未处理项。
 *
 * 推进语义（见 reviewQueue.nextAfterSave）：
 * - 正常补备注：跳到下一个未处理项（跳过已处理的）；
 * - 手动倒回去改备注：顺序走下一行 —— 否则回车会跳过中间已处理的条目、
 *   直接弹回"最新那条"（曾报过的 bug）；
 * - 回看模式（"从头再看一遍"）：同样顺序走，全部已处理时若复用前者会一按回车就"补完了"。
 *
 * 范围：默认"只看最近导入"（按最新批次的指纹圈定），可切"全部流水"。
 */

import { useMemo, useState } from 'react';
import type { CategoryId, ImportBatch, Tx } from '../../../core/types';
import {
  jdOrderIdOf,
  matchSnapshot,
  snapshotToNoteText,
  type JdOrderSnapshot,
} from '../../../core/enrich/snapshot';
import {
  buildReviewQueue,
  countUnreviewed,
  filterByFingerprint,
  findFirstUnreviewed,
  latestBatchFingerprints,
  nextAfterDelete,
  nextAfterSave,
} from '../../../core/query/reviewQueue';
import { CurrentCard } from './CurrentCard';
import { NeighborCard } from './NeighborCard';

interface Props {
  txs: Tx[];
  /** 导入批次记录 —— 用于"只看最近导入"的范围圈定 */
  batches: ImportBatch[];
  /** 京东订单快照索引（orderId → 快照），可为空 Map */
  snapshots: Map<string, JdOrderSnapshot>;
  onPatch: (id: string, patch: Partial<Tx>) => Promise<void> | void;
  onDelete: (ids: string[]) => Promise<void> | void;
  onGoLedger: () => void;
}

/** null = 跟随默认（有批次指纹就只看最近导入，否则全部） */
type Scope = 'latest' | 'all' | null;

export function ReviewPage({
  txs,
  batches,
  snapshots,
  onPatch,
  onDelete,
  onGoLedger,
}: Props) {
  /** null = 自动停在第一个未处理项；数字 = 用户手动移动过游标 */
  const [cursor, setCursor] = useState<number | null>(null);
  const [finished, setFinished] = useState(false);
  /** 结束方式：sequential = 顺序看到头了；all_done = 未处理项全部补完 */
  const [endedBySequence, setEndedBySequence] = useState(false);
  /** 回看模式：全部流水已处理完后的顺序浏览，Enter 保存并看下一条 */
  const [replay, setReplay] = useState(false);
  const [scope, setScope] = useState<Scope>(null);

  const latestFps = useMemo(() => latestBatchFingerprints(batches), [batches]);
  const effectiveScope: 'latest' | 'all' =
    scope ?? (latestFps ? 'latest' : 'all');

  const queue = useMemo(() => {
    const scoped =
      effectiveScope === 'latest' && latestFps
        ? filterByFingerprint(txs, latestFps)
        : txs;
    return buildReviewQueue(scoped);
  }, [txs, effectiveScope, latestFps]);

  const totalKeptCount = useMemo(() => buildReviewQueue(txs).length, [txs]);

  const pendingCount = useMemo(() => countUnreviewed(queue), [queue]);
  const doneCount = queue.length - pendingCount;

  const autoIndex = useMemo(() => findFirstUnreviewed(queue), [queue]);
  const index =
    cursor === null
      ? autoIndex >= 0
        ? autoIndex
        : 0
      : Math.min(cursor, Math.max(queue.length - 1, 0));

  const current = queue[index];
  const prev = index > 0 ? queue[index - 1] : undefined;
  const next = index + 1 < queue.length ? queue[index + 1] : undefined;

  // 只有游标处于"自动"状态时才用"没有未处理项"判定结束；
  // 用户手动点了某一条（cursor 有值）就必须照常显示，否则"从头再看一遍"会立刻被判完成。
  const isDone = queue.length === 0 || (cursor === null && (finished || autoIndex === -1));

  /** 落定下一个位置；null = 到头了或全部处理完了。 */
  const jumpTo = (nextIndex: number | null, bySequence = false) => {
    if (nextIndex === null) {
      setFinished(true);
      setEndedBySequence(bySequence);
      setReplay(false);
      setCursor(null);
    } else {
      setFinished(false);
      setEndedBySequence(false);
      setCursor(nextIndex);
    }
  };

  /**
   * 保存后推进：回看模式或正在编辑已处理过的条目时顺序走下一行，
   * 正常补备注时跳到下一个未处理项（见 nextAfterSave）。
   */
  const save = (patch: { note: string; category: CategoryId | null }) => {
    if (!current) return;
    const bySequence = replay || current.reviewed === true;
    const nextIdx = nextAfterSave(queue, index, replay);
    void onPatch(current.id, { ...patch, reviewed: true });
    jumpTo(nextIdx, bySequence);
  };

  /** 当前流水按京东快照推出的商品名建议（无匹配为 null） */
  const suggestion = useMemo(() => {
    if (!current || snapshots.size === 0) return null;
    const orderId = jdOrderIdOf(current);
    if (!orderId) return null;
    const hits = matchSnapshot(orderId, snapshots);
    return hits.length > 0 ? snapshotToNoteText(hits) : null;
  }, [current, snapshots]);

  const remove = async () => {
    if (!current) return;
    if (!window.confirm('删除这条流水？')) return;
    const bySequence = replay || current.reviewed === true;
    const nextIdx = nextAfterDelete(queue, index, replay);
    await onDelete([current.id]);
    jumpTo(nextIdx, bySequence);
  };

  const goPrev = () => {
    if (index <= 0) return;
    setFinished(false);
    setEndedBySequence(false);
    setCursor(index - 1);
  };

  const startReplay = () => {
    setFinished(false);
    setEndedBySequence(false);
    setReplay(true);
    setCursor(0);
  };

  /** 切范围：游标/完成态/回看全部重置 */
  const changeScope = (s: Scope) => {
    setScope(s);
    setCursor(null);
    setFinished(false);
    setEndedBySequence(false);
    setReplay(false);
  };

  if (!current || isDone) {
    const empty = queue.length === 0;
    const canSwitchAll = effectiveScope === 'latest' && totalKeptCount > queue.length;
    return (
      <div className="flex h-full flex-col items-center justify-center gap-4 p-10 text-center">
        <div className="text-lg font-medium">
          {empty
            ? effectiveScope === 'latest' && canSwitchAll
              ? '最近导入范围内没有流水了'
              : '还没有流水'
            : finished && endedBySequence
              ? '看到头了'
              : '全部处理完了'}
        </div>
        <div className="text-sm text-slate-500">
          {empty
            ? canSwitchAll
              ? `全部账本里还有 ${totalKeptCount} 条流水`
              : '先去导入账单'
            : `${effectiveScope === 'latest' ? '最近导入范围内' : ''}共 ${queue.length} 条流水，已补备注 ${doneCount} 条`}
        </div>
        <div className="flex flex-wrap justify-center gap-2">
          <button type="button" onClick={onGoLedger} className="btn-primary">
            查看流水
          </button>
          {queue.length > 0 && (
            <button type="button" onClick={startReplay} className="btn-ghost">
              从头再看一遍
            </button>
          )}
          {canSwitchAll && (
            <button type="button" onClick={() => changeScope('all')} className="btn-ghost">
              切换到全部流水
            </button>
          )}
        </div>
      </div>
    );
  }

  return (
    <div className="flex h-full flex-col">
      <div className="border-b border-slate-200 bg-white px-4 py-3">
        <div className="mb-2 flex items-center justify-between text-xs text-slate-500">
          <span className="flex items-center gap-2">
            {replay ? (
              <span className="rounded bg-violet-100 px-1.5 py-0.5 font-medium text-violet-700">
                回看模式 · 回车顺序浏览，可随时改备注
              </span>
            ) : (
              <>
                待处理 <b className="text-slate-900">{pendingCount}</b> 条 · 已完成 {doneCount}/
                {queue.length}
              </>
            )}
          </span>
          <span className="flex items-center gap-2">
            {latestFps && (
              <span className="flex overflow-hidden rounded border border-slate-200">
                <button
                  type="button"
                  onClick={() => changeScope('latest')}
                  className={`px-2 py-0.5 ${effectiveScope === 'latest' ? 'bg-slate-900 text-white' : 'bg-white text-slate-600 hover:bg-slate-50'}`}
                >
                  只看最近导入
                </button>
                <button
                  type="button"
                  onClick={() => changeScope('all')}
                  className={`px-2 py-0.5 ${effectiveScope === 'all' ? 'bg-slate-900 text-white' : 'bg-white text-slate-600 hover:bg-slate-50'}`}
                >
                  全部流水
                </button>
              </span>
            )}
            <span className="font-mono">
              {index + 1} / {queue.length}
            </span>
          </span>
        </div>
        <div className="h-1.5 w-full overflow-hidden rounded-full bg-slate-100">
          <div
            className="h-full rounded-full bg-slate-900 transition-all"
            style={{ width: `${queue.length ? (doneCount / queue.length) * 100 : 0}%` }}
          />
        </div>
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto p-4">
        <div className="mx-auto max-w-2xl space-y-3">
          <NeighborCard tx={prev} label="上一条" />

          <CurrentCard
            key={current.id}
            tx={current}
            suggestion={suggestion}
            onSave={save}
            onDelete={() => void remove()}
            onPrev={goPrev}
            hasPrev={index > 0}
          />

          <NeighborCard tx={next} label="下一条" />
        </div>
      </div>
    </div>
  );
}
