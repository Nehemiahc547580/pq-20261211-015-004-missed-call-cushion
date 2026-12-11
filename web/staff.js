import {call} from './api.js';
import {button, el, form, group, h, hour, option, p, panel, parseHour} from './parts.js';

const groups = [
  {key: 'active', title: '办理中'}, {key: 'waiting', title: '等候区'},
  {key: 'held', title: '过号暂挂'}, {key: 'done', title: '已办结'},
];

function waitingLine(row, site, send, disabled) {
  const tags = row.returned ? ' · 已回场复排' : '';
  const entry = el('li', {}, h(3, '排队号 ' + row.number), p(row.label + ' · ' + row.slot + tags));
  entry.append(group(button('叫号', () => send('call', {
    station: site, key: row.key, revision: row.revision,
  }), {disabled, 'data-call': row.number})));
  return entry;
}

function activeLine(row, site, send) {
  const entry = el('li', {}, h(3, '排队号 ' + row.number), p(row.label + ' · ' + row.slot));
  entry.append(group(
    button('确认办结', () => send('finish', {station: site, key: row.key, revision: row.revision}),
      {'data-finish': row.number}),
    button('过号暂挂', () => send('park', {station: site, key: row.key, revision: row.revision}),
      {class: 'alt', 'data-park': row.number})));
  return entry;
}

function plainLine(row) {
  const tags = row.returned ? ' · 已回场复排' : '';
  return el('li', {}, h(3, '排队号 ' + row.number), p(row.label + ' · ' + row.slot + tags));
}

export async function staff(host, sites, scope, changed, openReport, assist) {
  const picker = el('select', {name: 'staff-site'}, ...sites.map(item => option(item.id, item.name)));
  const now = el('input', {name: 'minute', type: 'time', required: true});
  const queues = el('div', {'aria-live': 'polite'});
  const clock = form(values => changed('advance', {minute: Number(parseHour(values.get('minute')))}, reload),
    el('label', {}, '推进演示时钟', now), group(el('button', {type: 'submit', 'data-clock': true}, '更新时间')));
  host.replaceChildren(h(2, '现场工作台'), p('本机合成演示'),
    panel(el('label', {}, '当前服务点', picker), clock, group(button('刷新现场队列', reload, {class: 'alt'}),
      button('协助签到', () => assist(sites.find(item => item.id === picker.value)), {'data-assist': true, class: 'alt'}),
      button('班次小结', () => openReport(sites.find(item => item.id === picker.value)), {'data-report': true, class: 'alt'}))),
    queues);
  let local;
  picker.addEventListener('change', reload);
  async function reload() {
    local?.abort();
    local = new AbortController();
    const signal = AbortSignal.any([scope, local.signal]);
    const id = picker.value;
    queues.textContent = '正在查看现场…';
    try {
      const data = await call('desk/' + id, {signal});
      if (signal.aborted) return;
      now.min = hour(data.now);
      now.value = hour(data.now);
      const submit = (operation, body) => changed(operation, body, reload);
      const renderGroup = ({key, title}) => {
        const rows = data[key];
        let cards;
        if (!rows.length) cards = p('暂无号码。');
        else if (key === 'active') cards = el('ol', {class: 'timeline'}, ...rows.map(row => activeLine(row, id, submit)));
        else if (key === 'waiting') cards = el('ol', {class: 'timeline'}, ...rows.map((row, index) =>
          waitingLine(row, id, submit, index > 0 || data.active.length > 0)));
        else cards = el('ol', {class: 'timeline'}, ...rows.map(plainLine));
        return panel(h(3, title, {'data-queue': key}), cards);
      };
      queues.replaceChildren(h(2, data.site.name, {'data-desk': id}), ...groups.map(renderGroup));
    } catch (error) {
      if (!signal.aborted) queues.textContent = error.message;
    }
  }
  await reload();
}
