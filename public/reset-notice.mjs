import { t, getLanguage } from './i18n.mjs';
import { escapeHtml as esc, formatReset } from './lib.mjs';

const SEEN = 'codex-deck.reset-notice.seen';
const stages = {
  announced: '提前预告', rollout: '正在生效', confirmed: '已确认完成',
  update: '公告有更新', withdrawn: '公告已撤回', expired: '预告已过期，尚未确认',
};
const localTime = ms => getLanguage() === 'zh-CN' ? `北京时间 ${formatReset(ms / 1000)}` : `${formatReset(ms / 1000)} UTC+8`;

// "Tomorrow by EOD" refers to the day after publication on the US west
// coast. Use the offset on the target date, including DST transitions.
function pacificDeadline(published) {
  const pacific = new Intl.DateTimeFormat('en-US', {
    timeZone: 'America/Los_Angeles', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', hourCycle: 'h23',
  });
  const parts = date => Object.fromEntries(pacific.formatToParts(date).map(p => [p.type, Number(p.value)]));
  const { year, month, day } = parts(published);
  const eightUTC = Date.UTC(year, month - 1, day + 2, 8);
  return eightUTC - parts(eightUTC).hour * 3600000;
}

function targetTime(notice) {
  if (!['announced', 'rollout', 'update'].includes(notice.stage)) return null;
  if (notice.expected) return notice.expected;
  if (/^tomorrow by (?:EOD|end of day)$/i.test(notice.window)) {
    return pacificDeadline(notice.published);
  }
  return null;
}

export function isResetExpected(notice, now = Date.now()) {
  if (!notice || !['announced', 'rollout', 'update'].includes(notice.stage)) return false;
  const target = targetTime(notice);
  if (target) return target > now;
  return notice.stage !== 'update' || Boolean(notice.window);
}

export function timing(notice, now = Date.now()) {
  if (!['announced', 'rollout', 'update'].includes(notice.stage)) return '';
  const target = targetTime(notice);
  if (target && target <= now) return t('预告时间已过，尚未确认完成');
  if (notice.expected) {
    return t(/\b(by|before)\b/i.test(notice.window) ? '预计在 {time} 前完成' : '预计在 {time} 左右', { time: localTime(notice.expected) });
  }
  if (target) return t('按美西时间推算，预计在 {time} 前完成', { time: localTime(target) });
  return notice.window || t('公告未给出具体时间');
}

export function noticeKey(notice) {
  // A metadata-only revision shouldn't bring a dismissed notice back.
  return JSON.stringify([notice.url, notice.stage, notice.expected, notice.window, notice.plans]);
}

export function bindResetNotice(banner, status) {
  const summary = status.querySelector('summary');
  const meta = status.querySelector('.reset-meta');
  let seen, lastView;
  try { seen = localStorage.getItem(SEEN); } catch { /* In-memory dismissal still works. */ }
  window.addEventListener('storage', event => {
    if (event.key === SEEN || event.key === null) seen = event.newValue;
  });

  return watch => {
    const item = watch?.latest;
    const key = item && noticeKey(item);
    const now = Date.now();
    const stale = watch?.dataAsOf && (now - watch.dataAsOf > 6 * 3600000 || watch.checkedAt - watch.dataAsOf > 3 * 3600000);
    const time = item && timing(item, now);
    const expected = isResetExpected(item, now);
    const view = JSON.stringify([watch, seen, stale, time, expected, getLanguage()]);
    if (view === lastView) return;
    lastView = view;
    banner.hidden = true;
    status.hidden = !watch;
    if (!watch) return;
    banner.classList.toggle('reset-expected', expected);
    status.classList.toggle('reset-expected', expected);

    const sync = watch.failed ? t('公告源暂不可用，将自动重试')
      : watch.dataAsOf ? t('公告数据截至 {time}', { time: localTime(watch.dataAsOf) }) : t('正在检查全局重置公告…');
    const next = watch.nextCheckAt > now ? t('下次检查 {time}', { time: localTime(watch.nextCheckAt) }) : '';
    const credit = `<a href="https://nextreset.org/developers/#dataset-codex" target="_blank" rel="noopener noreferrer">NextReset</a>`;
    const topic = t('Codex 全局额度重置');
    const label = item && t(stages[item.stage]);
    const link = item && `<a href="${esc(item.url)}" target="_blank" rel="noopener noreferrer">${t('查看原帖')} ↗</a>`;
    const posted = item && t('发布于 {time}', { time: localTime(item.published) });
    const scope = item && (item.plans.length ? t('适用套餐为 {plans}', { plans: item.plans.join(', ') }) : t('适用范围以账号用量页为准'));
    const warning = watch.failed ? sync : stale ? t('公告数据可能过期') : '';
    const headline = item?.stage === 'confirmed' ? t('上次确认于 {time}', { time: localTime(item.published) })
      : item ? [label, time].filter(Boolean).join(' · ') : watch.dataAsOf ? t('暂无重置预告') : '';
    summary.innerHTML = `<strong>${topic}</strong><span>${esc(headline || sync)}</span>
      ${warning && headline ? `<span class="reset-warning">${esc(warning)}</span>` : ''}`;
    meta.innerHTML = `${item ? `<div>${esc(posted)} · ${esc(scope)} · ${link}</div>` : ''}
      <div>${credit}${item ? ` · r${esc(item.revision)}` : ''} · ${sync}${next ? ` · ${next}` : ''}</div>`;
    if (!item || seen === key || item.stage === 'expired') return;
    if (item.published < watch.startedAt && !(targetTime(item) > watch.startedAt)) return;

    banner.innerHTML = `<div><div class="reset-heading"><strong>${topic}</strong><span class="reset-phase">${esc(label)}</span>
        ${time ? `<b>${esc(time)}</b>` : ''}</div>
      <small>${esc(scope)} · ${esc(posted)} · ${credit} · ${link}${warning ? ` · ${esc(warning)}` : ''}</small></div>
      <button class="button secondary" type="button">${t('知道了')}</button>`;
    status.hidden = true;
    status.open = false;
    banner.hidden = false;
    banner.querySelector('button').onclick = () => {
      seen = key;
      banner.hidden = true;
      status.hidden = false;
      try { localStorage.setItem(SEEN, seen); } catch { /* Browser storage is optional. */ }
    };
  };
}
