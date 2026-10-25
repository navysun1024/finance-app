import { describe, it, expect, beforeEach, vi, afterEach } from 'vitest'

const state = vi.hoisted(() => ({ sheets: {} as Record<string, any[]> }))

vi.mock('xlsx', () => ({
  utils: {
    book_new: () => ({}),
    json_to_sheet: (data: any[]) => ({ data }),
    book_append_sheet: (_wb: any, sheet: any, name: string) => {
      state.sheets[name] = sheet.data
    }
  },
  write: () => 'x'
}))

import { exportToExcel } from '../excel'

function stubDom() {
  const a: any = { href: '', download: '', click() {} }
  globalThis.document = {
    createElement: () => a,
    body: { appendChild() {}, removeChild() {} }
  } as any
  globalThis.URL.createObjectURL = () => 'blob:mock'
  globalThis.URL.revokeObjectURL = () => {}
  globalThis.Blob = class {} as any
}

const product = (over: Record<string, any>) => ({
  id: 'p', name: '产品', type: 'term_deposit', createdAt: 0, ...over
}) as any

const position = (over: Record<string, any>) => ({
  productId: 'p', totalShares: 1, avgCost: 0, currentNav: 1, marketValue: 0,
  profit: 0, profitRate: 0, annualRate: 0, holdingDays: 0, totalInvestment: 0,
  ...over
}) as any

describe('Excel 导出：已到期定存的区分', () => {
  beforeEach(() => {
    stubDom()
    vi.useFakeTimers()
    vi.setSystemTime(new Date(2026, 9, 25, 10, 0, 0))
    state.sheets = {}
  })
  afterEach(() => vi.useRealTimers())

  const products = [
    product({ id: 'matured', name: '招商银行2024-2年', maturityDate: '2026-04-07', interestRate: 2.15, durationMonths: 24 }),
    product({ id: 'active', name: '招商银行2026-2年', maturityDate: '2028-04-07', interestRate: 2.3, durationMonths: 24 }),
    product({ id: 'stock', name: '某股票', type: 'equity', code: '600000' })
  ]
  const positions = [
    position({ productId: 'matured', marketValue: 104300, profit: 4300, totalInvestment: 100000 }),
    position({ productId: 'active', marketValue: 200000, profit: 0, totalInvestment: 200000 }),
    position({ productId: 'stock', totalShares: 100, marketValue: 50000, profit: 5000, totalInvestment: 45000 })
  ]
  const transactions = [
    { id: 't1', productId: 'stock', type: 'buy', date: 0, amount: 45000, price: 450, shares: 100, fee: 0 }
  ] as any

  it('产品汇总用"状态"列标记已到期定存', async () => {
    await exportToExcel(products, positions, transactions)
    const rows = state.sheets['产品汇总']
    expect(rows.find(r => r['产品名称'] === '招商银行2024-2年')['状态']).toBe('已到期')
    expect(rows.find(r => r['产品名称'] === '招商银行2026-2年')['状态']).toBe('持有中')
    expect(rows.find(r => r['产品名称'] === '某股票')['状态']).toBe('持有中')
  })

  it('定存专属列只对定存填充', async () => {
    await exportToExcel(products, positions, transactions)
    const rows = state.sheets['产品汇总']
    const matured = rows.find(r => r['产品名称'] === '招商银行2024-2年')
    expect(matured['到期日']).toBe('2026-04-07')
    expect(matured['年利率(%)'].v).toBe(2.15)
    expect(matured['期限(月)'].v).toBe(24)

    const stock = rows.find(r => r['产品名称'] === '某股票')
    expect(stock['年利率(%)']).toBe('')
    expect(stock['到期日']).toBe('')
  })

  it('投资汇总的总资产排除已到期定存', async () => {
    await exportToExcel(products, positions, transactions)
    const summary = state.sheets['投资汇总']
    const value = (k: string) => summary.find(r => r['指标'] === k)['数值'].v

    // 200000 + 50000，不含已到期的 104300
    expect(value('总资产')).toBe(250000)
    expect(value('累计投入')).toBe(245000)
    expect(value('总盈亏')).toBe(5000)
    expect(value('产品数量')).toBe(3)
    expect(value('其中已到期定存')).toBe(1)
  })
})
