/**
 * Adapted from @deepseek-ai/dsh-client-ui-chat 0.2.2-rc.5 (MIT),
 * src/client/chat/message-chrome.ts. Copyright (c) 2026 DeepSeek.
 * See ./THIRD_PARTY_NOTICES.md for the license text.
 *
 * Local subset: the message-clock formatter and the date-template seat it reads.
 * `formatMessageClock` is unchanged from upstream.
 */

/** The date-template share of the conversation dictionary the clock consumes. */
export type ClockTranslate = (
  key: 'clock.md' | 'clock.ymd',
  params: { y: number; m: number; d: number },
) => string

function pad2(n: number): string {
  return String(n).padStart(2, '0')
}

/**
 * Compact local timestamp for message IconActions. Same calendar day →
 * `HH:mm`; earlier this year → the `clock.md` date template + clock; other
 * years → the `clock.ymd` template + clock. Pure: the date templates arrive
 * through the caller's locale seat.
 * @param time - Unix epoch ms from the source session event.
 * @param t - translate seat supplying the `clock.md` / `clock.ymd` templates.
 * @param now - Reference instant for the day/year cut (defaults to wall clock).
 * @returns Date-aware clock string (24-hour, zero-padded time).
 */
export function formatMessageClock(time: number, t: ClockTranslate, now: number = Date.now()): string {
  const d = new Date(time)
  const n = new Date(now)
  const clock = `${pad2(d.getHours())}:${pad2(d.getMinutes())}`
  if (
    d.getFullYear() === n.getFullYear()
    && d.getMonth() === n.getMonth()
    && d.getDate() === n.getDate()
  ) {
    return clock
  }
  const params = { y: d.getFullYear(), m: d.getMonth() + 1, d: d.getDate() }
  const md = d.getFullYear() === n.getFullYear() ? t('clock.md', params) : t('clock.ymd', params)
  return `${md} ${clock}`
}
