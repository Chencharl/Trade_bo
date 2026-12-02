import { activeAccounts, openingGap } from './openingGap'
import { type ForwardReport } from './forwardLedger'
import { money, names, signedMoney, type Text } from './spyDaily'

export default function OpeningComparison({
  r,
  day,
  t,
}: {
  r: ForwardReport
  day: string
  t: Text
}) {
  const gap = openingGap(r, day)
  const labels = names(t)
  const rows = [
    ['prior', t('Gap at previous close', '前一收盘已形成的差额')],
    ['price', t('Overnight price change', '隔夜价格变动带来的差额')],
    ['dividend', t('Dividend entitlement', '本次除息带来的差额')],
    ['commission', t('Commission difference', '本次手续费差额')],
    ['slippage', t('Slippage difference', '本次滑点差额')],
    ['total', t('Net gap at this open', '本次开盘扣费后总差额')],
  ] as const
  return (
    <div className="fw-comparison">
      <h3>
        {t(
          'How did each strategy compare with holding SPY?',
          '扣费后，比持有 SPY 多赚或少赚多少？',
        )}
      </h3>
      <p>
        {t('Shares held overnight', '隔夜持股数')} · {t('Model', '模型')}{' '}
        {gap.model.shares.toFixed(4)} · {t('Trend', '趋势')} {gap.trend.shares.toFixed(4)} ·{' '}
        {t('Hold SPY', '持有 SPY')} {gap.marketShares.toFixed(4)}
      </p>
      <table aria-label={t('Opening gap versus holding SPY', '开盘相对持有 SPY 的差额')}>
        <thead>
          <tr>
            <th scope="col">{t('Difference in dollars', '差额（美元）')}</th>
            {activeAccounts.map((k) => (
              <th key={k} scope="col">
                {labels[k]}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map(([field, label]) => (
            <tr key={field} className={field === 'total' ? 'fw-net' : undefined}>
              <th scope="row">{label}</th>
              {activeAccounts.map((k) => {
                const value = gap[k][field]
                return (
                  <td key={k}>
                    {value === null ? '—' : Math.abs(value) < 0.005 ? money(0) : signedMoney(value)}
                  </td>
                )
              })}
            </tr>
          ))}
        </tbody>
      </table>
      <small>
        {gap.model.total === null
          ? t(
              'Only the prior-close gap is known. The other amounts appear with the opening receipt.',
              '目前只知道前一收盘差额。收到开盘价后，其余金额会自动补齐。',
            )
          : t(
              'Positive amounts put the strategy ahead of holding SPY. Totals use unrounded amounts and the same opening price for all accounts.',
              '正数表示策略领先持有 SPY。总差额以未取整金额和同一开盘价计算。',
            )}
      </small>
    </div>
  )
}
