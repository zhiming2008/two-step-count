import { describe, expect, it } from 'vitest';
import type { Tx } from '../src/core/types';
import { parseBackupJson, toBackupJson, toCsv } from '../src/core/export';

function mkTx(partial: Partial<Tx> & { id: string; time: number }): Tx {
  return {
    source: 'wechat',
    direction: 'out',
    amount: 1000,
    effectiveAmount: 1000,
    counterparty: '商店',
    product: '商品',
    payMethod: '零钱',
    txType: '商户消费',
    status: '支付成功',
    orderId: partial.id,
    merchantId: '',
    billNote: '',
    refundFlag: 'none',
    refundAmount: 0,
    dropped: false,
    dropReason: null,
    internal: false,
    category: 'shopping',
    note: '',
    reviewed: false,
    fingerprint: `fp-${partial.id}`,
    createdAt: 0,
    updatedAt: 0,
    ...partial,
  };
}

describe('导出 CSV 与备份校验', () => {
  it('toCsv 自动排除 dropped 流水并按时间倒序', () => {
    const keptOld = mkTx({ id: '1', time: new Date(2026, 7, 1, 10, 0, 0).getTime(), note: '老笔' });
    const keptNew = mkTx({ id: '2', time: new Date(2026, 7, 2, 10, 0, 0).getTime(), note: '新笔' });
    const droppedRefund = mkTx({
      id: '3',
      time: new Date(2026, 7, 3, 10, 0, 0).getTime(),
      direction: 'in',
      effectiveAmount: 5000,
      dropped: true,
      note: '退款回流',
    });

    const csv = toCsv([keptOld, droppedRefund, keptNew], (id) => id ?? '其他');
    const lines = csv.replace(/^\uFEFF/, '').split('\r\n');
    expect(lines).toHaveLength(3); // 表头 + 2 条有效流水
    expect(lines[1]).toContain('新笔');
    expect(lines[2]).toContain('老笔');
    expect(csv).not.toContain('退款回流');
  });

  it('parseBackupJson 拒绝缺少主键或时间损坏的备份', () => {
    const bad = JSON.stringify({
      app: 'two-step-count',
      version: 1,
      txs: [{ time: 123 }], // 缺少 id
      batches: [],
    });
    expect(() => parseBackupJson(bad)).toThrow(/格式损坏/);
  });

  it('parseBackupJson 自动迁移旧版分类 housing -> transport', () => {
    const legacy = mkTx({
      id: 'legacy-1',
      time: Date.now(),
      category: 'housing' as unknown as Tx['category'],
    });
    const parsed = parseBackupJson(toBackupJson([legacy], []));
    expect(parsed.txs[0].category).toBe('transport');
  });
});
