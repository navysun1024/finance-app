import type { Product, Transaction, Position } from '@/types'
import { PRODUCT_SUB_TYPE_OPTIONS } from '@/types'
import { PRODUCT_TYPE_OPTIONS, TRANSACTION_TYPE_OPTIONS } from '@/composables/useFinance'

// 判断是否为自选产品（与 Products.vue 中 productStatusMap 逻辑一致）
// 非定期存款、无持仓份额（≤0.01）、且无买入交易记录的产品视为自选
function isWatchlist(product: Product, positions: Position[], transactions: Transaction[]): boolean {
  return getProductStatus(product, positions, transactions) === 'watchlist'
}

type ExportStatus = 'holding' | 'closed' | 'watchlist' | 'matured'

const STATUS_LABELS: Record<ExportStatus, string> = {
  holding: '持有中',
  closed: '已清仓',
  watchlist: '自选',
  matured: '已到期'
}

// 产品状态（与 Products.vue 的 productStatusMap 判定一致）
function getProductStatus(
  product: Product,
  positions: Position[],
  transactions: Transaction[]
): ExportStatus {
  if (product.type === 'term_deposit') {
    // 到期日之后视为已到期，默认不再持有
    if (product.maturityDate && Date.now() > new Date(product.maturityDate).getTime()) {
      return 'matured'
    }
    return 'holding'
  }
  const position = positions.find(pos => pos.productId === product.id)
  if ((position?.totalShares ?? 0) > 0.01) return 'holding'
  if (transactions.some(t => t.productId === product.id && t.type === 'buy')) return 'closed'
  return 'watchlist'
}

export async function exportToExcel(
  products: Product[],
  positions: Position[],
  transactions: Transaction[]
): Promise<void> {
  const XLSX = await import('xlsx')

  // 导出时排除自选产品
  const filteredProducts = products.filter(p => !isWatchlist(p, positions, transactions))
  const filteredProductIds = new Set(filteredProducts.map(p => p.id))
  const filteredTransactions = transactions.filter(t => filteredProductIds.has(t.productId))

  const workbook = XLSX.utils.book_new()

  const productsData = filteredProducts.map(p => {
    const position = positions.find(pos => pos.productId === p.id)
    const typeOption = PRODUCT_TYPE_OPTIONS.find(t => t.value === p.type)
    const subTypeOption = PRODUCT_SUB_TYPE_OPTIONS.find(s => s.value === (p.subType || ''))
    const status = getProductStatus(p, positions, transactions)
    const isTermDeposit = p.type === 'term_deposit'
    return {
      '产品名称': p.name,
      '产品类型': typeOption?.label || p.type,
      '子类型': subTypeOption?.label || '',
      '状态': STATUS_LABELS[status],
      '产品代码': p.code || '',
      '持有人': p.holder || '',
      '持有份额': { v: position?.totalShares || 0, t: 'n', z: '0.0000' },
      '平均成本': { v: position?.avgCost || 0, t: 'n', z: '0.0000' },
      '当前净值': { v: position?.currentNav || 0, t: 'n', z: '0.0000' },
      '当前市值': { v: Math.round(position?.marketValue || 0), t: 'n', z: '0' },
      '盈亏金额': { v: position?.profit || 0, t: 'n', z: '0.00' },
      '收益率(%)': { v: position?.profitRate || 0, t: 'n', z: '0.00' },
      '年化收益率(%)': { v: position?.annualRate || 0, t: 'n', z: '0.00' },
      '持有天数': { v: position?.holdingDays || 0, t: 'n', z: '0' },
      '年利率(%)': isTermDeposit ? { v: p.interestRate || 0, t: 'n', z: '0.00' } : '',
      '期限(月)': isTermDeposit ? { v: p.durationMonths || 0, t: 'n', z: '0' } : '',
      '到期日': isTermDeposit ? (p.maturityDate || '') : '',
      '备注': p.note || ''
    }
  })
  const productsSheet = XLSX.utils.json_to_sheet(productsData)
  productsSheet['!cols'] = [
    { wch: 20 }, { wch: 10 }, { wch: 12 }, { wch: 10 },
    { wch: 12 }, { wch: 10 }, { wch: 12 }, { wch: 12 },
    { wch: 12 }, { wch: 12 }, { wch: 12 }, { wch: 12 },
    { wch: 14 }, { wch: 10 }, { wch: 11 }, { wch: 9 },
    { wch: 12 }, { wch: 20 }
  ]
  XLSX.utils.book_append_sheet(workbook, productsSheet, '产品汇总')

  const transactionsData = filteredTransactions
    .filter(t => t.type !== 'nav_update')
    .sort((a, b) => b.date - a.date)
    .map(t => {
      const product = filteredProducts.find(p => p.id === t.productId)
      const typeOption = TRANSACTION_TYPE_OPTIONS.find(type => type.value === t.type)
      return {
        '日期': new Date(t.date).toLocaleDateString('zh-CN'),
        '产品名称': product?.name || '未知',
        '交易类型': typeOption?.label || t.type,
        '金额(元)': { v: t.amount, t: 'n', z: '0.00' },
        '单价/净值': { v: t.price, t: 'n', z: '0.0000' },
        '份额': { v: t.shares, t: 'n', z: '0.0000' },
        '手续费(元)': { v: t.fee, t: 'n', z: '0.00' },
        '备注': t.note || ''
      }
    })
  const transactionsSheet = XLSX.utils.json_to_sheet(transactionsData)
  transactionsSheet['!cols'] = [
    { wch: 12 }, { wch: 20 }, { wch: 10 },
    { wch: 12 }, { wch: 12 }, { wch: 12 },
    { wch: 12 }, { wch: 20 }
  ]
  XLSX.utils.book_append_sheet(workbook, transactionsSheet, '交易明细')

  // 汇总口径与概览页一致：已到期定存不再视为持有，不计入总资产/投入/盈亏
  const activePositions = filteredProducts
    .map(product => ({
      product,
      position: positions.find(pos => pos.productId === product.id)
    }))
    .filter(({ product, position }) =>
      position && getProductStatus(product, positions, transactions) !== 'matured'
    )
  const maturedCount = filteredProducts.filter(
    p => getProductStatus(p, positions, transactions) === 'matured'
  ).length

  const totalAssets = activePositions.reduce((sum, { position }) => sum + (position!.marketValue || 0), 0)
  const totalProfit = activePositions.reduce((sum, { position }) => sum + (position!.profit || 0), 0)
  const totalInvestment = activePositions.reduce((sum, { position }) => sum + (position!.totalInvestment || 0), 0)
  const summaryData = [
    { '指标': '总资产', '数值': { v: totalAssets, t: 'n', z: '0.0' } },
    { '指标': '累计投入', '数值': { v: totalInvestment, t: 'n', z: '0.00' } },
    { '指标': '总盈亏', '数值': { v: totalProfit, t: 'n', z: '0.00' } },
    { '指标': '总收益率(%)', '数值': { v: totalInvestment > 0 ? ((totalProfit / totalInvestment) * 100) : 0, t: 'n', z: '0.00' } },
    { '指标': '产品数量', '数值': { v: filteredProducts.length, t: 'n', z: '0' } },
    { '指标': '其中已到期定存', '数值': { v: maturedCount, t: 'n', z: '0' } },
    { '指标': '交易记录数', '数值': { v: filteredTransactions.length, t: 'n', z: '0' } },
    { '指标': '导出时间', '数值': new Date().toLocaleString('zh-CN') }
  ]
  const summarySheet = XLSX.utils.json_to_sheet(summaryData)
  summarySheet['!cols'] = [{ wch: 15 }, { wch: 20 }]
  XLSX.utils.book_append_sheet(workbook, summarySheet, '投资汇总')

  const wopts = { bookType: 'xlsx' as const, bookSST: false, type: 'binary' as const }
  const wbout = XLSX.write(workbook, wopts)
  const blob = new Blob([s2ab(wbout)], { type: 'application/octet-stream' })
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = `投资明细_${new Date().toISOString().split('T')[0]}.xlsx`
  document.body.appendChild(a)
  a.click()
  document.body.removeChild(a)
  URL.revokeObjectURL(url)
}

function s2ab(s: string): ArrayBuffer {
  const buf = new ArrayBuffer(s.length)
  const view = new Uint8Array(buf)
  for (let i = 0; i < s.length; i++) {
    view[i] = s.charCodeAt(i) & 0xFF
  }
  return buf
}
