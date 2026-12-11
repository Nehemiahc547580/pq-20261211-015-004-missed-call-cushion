import {arrivalLead} from '../station/timing.js';
import {button, el, group, h, hour, p, panel} from './parts.js';

const stages = {booked: '已预约', cancelled: '已取消', expired: '已过签到时段',
  queued: '已签到等候', called: '窗口办理中', served: '已办结', parked: '过号暂挂'};

export function passView(host, ticket, options) {
  const key = el('code', {'data-code': ticket.key}, ticket.key);
  const reminders = [];
  const commands = [
    button('刷新预约卡', () => options.refresh(ticket.key), {class: 'alt'}),
    el('a', {href: '/api/ticket/' + ticket.key + '.txt', download: true}, '下载预约卡'),
    button('办理记录', () => options.history(ticket.key), {class: 'alt', 'data-history': ticket.key}),
  ];
  if (ticket.state === 'booked') {
    const tooEarly = ticket.now < ticket.start - arrivalLead;
    if (tooEarly) reminders.push(p('可从 ' + hour(ticket.start - arrivalLead) + ' 开始签到。', {class: 'muted'}));
    commands.unshift(button('在此站签到', () => options.send('arrive', {
      key: ticket.key, revision: ticket.revision, station: ticket.place.id,
    }), {disabled: tooEarly, 'data-arrive': true}));
    commands.push(button('更换预约时段', () => options.move(ticket), {'data-move': true, class: 'alt'}),
      button('取消预约', () => cancel(), {'data-cancel': true, class: 'alt'}));
  }
  if (ticket.state === 'queued') {
    if (ticket.ahead !== null && ticket.ahead !== undefined) {
      reminders.push(p('前方还有 ' + ticket.ahead + ' 位。', {'data-ahead': ticket.ahead}));
    }
    if (ticket.returns > 0) reminders.push(p('已使用回场复排，再次过号将失去候检资格。', {class: 'muted'}));
    commands.push(button('更换预约时段', () => options.move(ticket), {'data-move': true, class: 'alt'}),
      button('取消预约', () => cancel(), {'data-cancel': true, class: 'alt'}));
  }
  if (ticket.state === 'parked') {
    reminders.push(p('号码保留不变，窗口已呼叫下一位。'));
    if (ticket.canReturn) {
      reminders.push(p('可在 ' + hour(ticket.end) + ' 前回场复排一次：若等候区有人，将排在队首等候号之后作为缓冲。',
        {class: 'muted'}));
      commands.unshift(button('回场复排', () => options.send('return', {
        key: ticket.key, revision: ticket.revision, station: ticket.place.id,
      }), {'data-return': true}));
    } else {
      reminders.push(p('该票已失去本站复排与继续候检资格。', {class: 'muted', 'data-disqualified': true}));
    }
    commands.push(button('更换预约时段', () => options.move(ticket), {'data-move': true, class: 'alt'}),
      button('取消预约', () => cancel(), {'data-cancel': true, class: 'alt'}));
  }
  const confirm = el('div', {'aria-live': 'polite'});
  function cancel() {
    confirm.replaceChildren(p('取消后该票立刻离开现场队列，名额将释放。'), group(
      button('确认取消', () => options.send('cancel', {key: ticket.key, revision: ticket.revision})),
      button('保留预约', () => confirm.replaceChildren(), {class: 'alt'})));
  }
  host.replaceChildren(panel(h(2, '预约卡'), p(stages[ticket.state], {'data-stage': ticket.state}),
    p(ticket.place.name + ' · ' + ticket.time), p(ticket.place.note),
    p(ticket.roleName),
    p(ticket.number === null ? '签到后生成排队号' : '排队号 ' + ticket.number, {'data-queue-number': ticket.number ?? 0}),
    el('p', {}, '到场代码 ', key), ...reminders, group(...commands), confirm));
}
