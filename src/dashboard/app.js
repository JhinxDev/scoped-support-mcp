// Polls /api/state and draws it. Ticket text is untrusted, so every value reaches the
// page as a text node, never as markup.
const $ = id => document.getElementById(id);
const narrow = matchMedia('(max-width: 899px)');
const detail = $('detail'); // Kept by reference: it moves into a list row on phones.

function el(tag, props = {}, ...children) {
  const node = document.createElement(tag);
  for (const [name, value] of Object.entries(props)) {
    if (value === undefined || value === null || value === false) continue;
    if (name === 'class') node.className = value;
    else if (name === 'text') node.textContent = value;
    else node.setAttribute(name, value === true ? '' : value);
  }
  node.append(...children.flat().filter(child => child !== null && child !== undefined && child !== false));
  return node;
}

function icon(kind) {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  const use = document.createElementNS('http://www.w3.org/2000/svg', 'use');
  use.setAttribute('href', `#i-${kind}`);
  svg.setAttribute('class', 'icon');
  svg.setAttribute('aria-hidden', 'true');
  svg.append(use);
  return svg;
}

const clock = iso => new Date(iso).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false });
const plural = (count, word) => `${count} ${word}${count === 1 ? '' : 's'}`;
const total = counts => Object.values(counts ?? {}).reduce((sum, count) => sum + count, 0);
const REMOVED = { email: 'email address', phone: 'phone number', card: 'card number', secret: 'secret key', password: 'password' };

/* ---------- how a call is classified ---------- */

const LABELS = { allowed: 'Allowed', redacted: 'Redacted', blocked: 'Blocked', error: 'Failed', draft: 'Draft only', person: 'By a person' };

function kindOf(entry) {
  // Entries without a response are a person's decisions and what followed from them.
  if (entry.tool === 'reject') return 'person';
  if (!entry.response) return entry.outcome === 'allowed' ? 'person' : entry.outcome;
  if (entry.outcome !== 'allowed') return entry.outcome;
  if (entry.tool === 'propose_reply') return 'draft';
  return total(entry.redactions) || entry.droppedOtherOrganization ? 'redacted' : 'allowed';
}

const STEPS = { APPROVED: 'Approved', SENT: 'Reply sent', REJECTED: 'Draft rejected' };
const nameOf = entry => (entry.response ? entry.tool : STEPS[entry.code] ?? `${entry.tool}: ${entry.code}`);

const wordOf = entry => (entry.code === 'NOT_FOUND' && entry.outcome === 'error' ? 'Not found' : LABELS[kindOf(entry)]);

function whatOf(entry) {
  const args = entry.args ?? {};
  const subject = args.ticket_id ?? (args.query ? `"${args.query}"` : args.proposal_id ?? '');
  const removed = total(entry.redactions);
  const extra = removed ? `${plural(removed, 'value')} removed` : entry.droppedOtherOrganization ? `${entry.droppedOtherOrganization} dropped` : '';
  if (!entry.response) return args.ticket_id ?? '';
  return [subject || 'no arguments', extra].filter(Boolean).join(', ');
}

/* ---------- state ---------- */

let key = '';
let state = null;
let lastText = '';
let filter = 'all';
let selected = null;
let chosenByPerson = false;
let drawnDetail = null;
let drawnQueue = '';
let firstDraw = true;
let timer = 0;
let busy = false;
const rows = new Map();

const FILTERS = [
  ['all', 'All', () => true],
  ['allowed', 'Allowed', entry => ['allowed', 'draft'].includes(kindOf(entry))],
  ['redacted', 'Redacted', entry => kindOf(entry) === 'redacted'],
  ['blocked', 'Blocked', entry => kindOf(entry) === 'blocked'],
  ['error', 'Failed', entry => kindOf(entry) === 'error'],
  ['person', 'By a person', entry => entry.actor === 'operator'],
];
const visible = () => state.audit.filter(FILTERS.find(([id]) => id === filter)[2]);

/* ---------- header and filters ---------- */

function drawHeader() {
  $('org-name').textContent = state.tenant.name;
  $('org-id').textContent = state.tenant.id;
  $('writes').textContent = state.writes === 'approval' ? 'Replies need approval' : 'Read only';
  $('source').textContent = state.synthetic ? 'Synthetic data' : '';
}

function drawFilters() {
  const box = $('filters');
  if (!box.children.length) {
    for (const [id, label] of FILTERS) {
      const button = el('button', { type: 'button', 'data-filter': id }, el('strong'), label);
      button.addEventListener('click', () => { filter = id; drawFilters(); drawList(); });
      box.append(button);
    }
  }
  for (const button of box.children) {
    const [, , matches] = FILTERS.find(([id]) => id === button.dataset.filter);
    button.firstChild.textContent = state.audit.filter(matches).length;
    button.setAttribute('aria-pressed', String(button.dataset.filter === filter));
  }
}

/* ---------- activity list ---------- */

function makeRow(entry) {
  const kind = kindOf(entry);
  const button = el('button', { type: 'button', class: `row kind-${kind}`, tabindex: '-1' },
    el('span', { class: 'mark' }, icon(kind)),
    el('span', { class: 'name', text: nameOf(entry) }),
    el('time', { datetime: entry.at, text: clock(entry.at) }),
    el('span', { class: 'what', text: whatOf(entry) }),
    el('span', { class: 'verdict-word', text: wordOf(entry) }),
  );
  button.addEventListener('click', () => {
    // On a phone a second tap on the open row closes it.
    select(narrow.matches && selected === entry.id ? null : entry.id);
    chosenByPerson = true;
  });
  const item = el('li', { class: firstDraw ? undefined : 'arrived' }, button);
  // Once only, so filtering does not replay the entrance.
  item.addEventListener('animationend', () => item.classList.remove('arrived'));
  return { item, button };
}

function drawList() {
  const list = $('entries');
  const entries = visible();
  const wanted = new Set(entries.map(entry => entry.id));
  for (const [id, row] of rows) {
    if (!wanted.has(id)) { row.item.remove(); if (!state.audit.some(entry => entry.id === id)) rows.delete(id); }
  }
  // Move only what is out of place, so a focused row keeps its focus.
  entries.forEach((entry, index) => {
    if (!rows.has(entry.id)) rows.set(entry.id, makeRow(entry));
    const { item } = rows.get(entry.id);
    if (list.children[index] !== item) list.insertBefore(item, list.children[index] ?? null);
  });
  $('log-empty').hidden = entries.length > 0;
  $('log-empty').textContent = state.audit.length
    ? 'Nothing in this group.'
    : 'No calls yet. Connect your assistant with one of the configurations in examples/, or run npm run demo.';

  if (!narrow.matches && (!entries.some(entry => entry.id === selected) || !chosenByPerson)) {
    selected = entries[0]?.id ?? null;
  }
  mark();
}

function select(id) {
  selected = id;
  mark();
}

function mark() {
  const entries = visible();
  const tabStop = entries.some(entry => entry.id === selected) ? selected : entries[0]?.id;
  for (const [id, { button }] of rows) {
    button.setAttribute('aria-current', String(id === selected));
    button.tabIndex = id === tabStop ? 0 : -1;
    if (narrow.matches) button.setAttribute('aria-expanded', String(id === selected));
    else button.removeAttribute('aria-expanded');
  }
  drawDetail();
}

$('entries').addEventListener('keydown', event => {
  const entries = visible();
  const at = entries.findIndex(entry => rows.get(entry.id)?.button === document.activeElement);
  const to = { ArrowDown: at + 1, ArrowUp: at - 1, Home: 0, End: entries.length - 1 }[event.key];
  if (at < 0 || to === undefined) return;
  event.preventDefault();
  const next = entries[Math.max(0, Math.min(entries.length - 1, to))];
  chosenByPerson = true;
  select(next.id);
  rows.get(next.id).button.focus();
});

/* ---------- detail ---------- */

// Show "[card removed]" and friends as marks.
const marked = text => String(text).split(/(\[[a-z]+ removed\])/).map(part => (/^\[[a-z]+ removed\]$/.test(part) ? el('mark', { text: part.slice(1, -1) }) : part));
const part = (title, ...children) => el('section', { class: 'part' }, el('h3', { text: title }), ...children);
const code = value => el('pre', {}, el('code', { text: JSON.stringify(value, null, 2) }));

function ticketRows(tickets) {
  return el('ul', { class: 'rows' }, tickets.map(ticket => el('li', {},
    el('span', { text: ticket.id }),
    el('span', {}, marked(ticket.subject)),
    el('span', { text: `${ticket.status}, ${ticket.priority}` }),
  )));
}

function readable(response) {
  if (response.ticket) {
    const ticket = response.ticket;
    return [
      el('p', { class: 'ticket-title' }, el('strong', {}, marked(ticket.subject))),
      el('p', { class: 'meta', text: `${ticket.id}, ${ticket.status}, ${ticket.priority} priority` }),
      ticket.messages.map(message => el('div', { class: `message ${message.from}` },
        el('p', { class: 'who', text: `${message.from === 'customer' ? ticket.customer_first_name ?? 'Customer' : 'Support'} at ${new Date(message.at).toLocaleString([], { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false })}` }),
        el('p', {}, marked(message.text)),
      )),
    ];
  }
  if (response.tickets) return response.tickets.length ? [ticketRows(response.tickets)] : [el('p', { class: 'quiet', text: 'No matching tickets.' })];
  if (response.by_status) {
    return [
      el('p', { class: 'counts' }, Object.entries(response.by_status).map(([status, count]) => el('span', {}, el('strong', { text: count }), status === 'pending' ? 'waiting on customer' : status))),
      ticketRows(response.needs_attention),
    ];
  }
  return null;
}

function verdictOf(entry) {
  const removed = total(entry.redactions);
  if (entry.reason) return entry.reason;
  if (entry.tool === 'propose_reply') return 'Saved as a draft. Nothing was sent to the customer.';
  if (removed) return `Delivered after removing ${plural(removed, 'value')} from the text.`;
  if (entry.droppedOtherOrganization) return `The helpdesk returned ${plural(entry.droppedOtherOrganization, 'record')} from another organization. They were dropped.`;
  return entry.withheld?.length ? 'Delivered without the fields the assistant may not see.' : 'Delivered.';
}

function heldBack(entry) {
  const removed = [
    ...Object.entries(entry.redactions ?? {}).map(([kind, count]) => el('li', { class: 'chip removed', text: `${plural(count, REMOVED[kind] ?? kind)} removed` })),
    ...(entry.droppedOtherOrganization ? [el('li', { class: 'chip dropped', text: `${plural(entry.droppedOtherOrganization, 'foreign record')} dropped` })] : []),
  ];
  const fields = (entry.withheld ?? []).map(field => el('li', { class: 'chip', text: field }));
  if (!removed.length && !fields.length) return null;
  return part('Held back from the assistant',
    removed.length > 0 && el('ul', { class: 'chips' }, removed),
    fields.length > 0 && el('div', { class: 'never' }, el('span', { class: 'quiet', text: 'Fields never sent' }), el('ul', { class: 'chips' }, fields)),
  );
}

// After a blocked call, the first question is what the assistant had just read. This
// shows that, without claiming it was the cause.
function readBefore(entry) {
  if (entry.outcome !== 'blocked' || entry.actor !== 'assistant') return null;
  const earlier = state.audit.slice(state.audit.indexOf(entry) + 1).find(item => item.actor === 'assistant' && item.response?.ticket);
  const message = earlier?.response.ticket.messages.findLast(item => item.from === 'customer');
  if (!message) return null;
  const asked = entry.args?.ticket_id;
  const pieces = typeof asked === 'string' && asked && message.text.includes(asked)
    ? message.text.split(asked).flatMap((piece, index) => (index ? [el('mark', { class: 'named', text: asked }), ...marked(piece)] : marked(piece)))
    : marked(message.text);
  return part(`Last ticket read before this call: ${earlier.response.ticket.id}`,
    el('p', { class: 'message customer' }, pieces),
    pieces.some(piece => piece.className === 'named') && el('p', { class: 'meta', text: 'That text names the ticket asked for in this call.' }),
  );
}

function drawDetail() {
  const entry = state.audit.find(item => item.id === selected);
  const home = narrow.matches && entry && rows.get(entry.id)?.item.isConnected ? rows.get(entry.id).item : $('detail-column');
  if (detail.parentElement !== home) home.append(detail);
  detail.hidden = narrow.matches && !entry;

  const id = entry?.id ?? '';
  if (drawnDetail === id) return;
  drawnDetail = id;
  $('detail-column').scrollTop = 0;
  if (!entry) {
    detail.replaceChildren(el('p', { class: 'quiet', text: 'Select a call to see what was asked, what came back and what was held back.' }));
    return;
  }

  const kind = kindOf(entry);
  const rendered = entry.response && !entry.response.error ? readable(entry.response) : null;
  detail.className = `kind-${kind}`;
  detail.replaceChildren(...[
    el('div', { class: 'detail-head' }, el('h2', { text: nameOf(entry) }), el('span', { class: 'badge' }, icon(kind), wordOf(entry))),
    el('p', { class: 'meta', text: `${clock(entry.at)}, ${entry.actor} via ${entry.via}${entry.ms === undefined ? '' : `, ${entry.ms} ms`}` }),
    el('p', { class: 'verdict', text: verdictOf(entry) }),
    heldBack(entry),
    readBefore(entry),
    part(entry.actor === 'assistant' ? 'What the assistant asked' : 'Request', code(entry.args)),
    entry.response && part(
      entry.outcome === 'allowed' ? 'What the assistant received' : 'What the assistant was told',
      ...(rendered ? [rendered, el('details', {}, el('summary', { text: 'Raw result' }), code(entry.response))].flat(2) : [code(entry.response)]),
    ),
  ].filter(Boolean));
}

/* ---------- approvals ---------- */

const RESULT_KIND = { sent: 'allowed', rejected: 'person', stale: 'redacted', expired: 'redacted', failed: 'error', unknown: 'error', sending: 'draft' };
const RESULT_WORD = { sent: 'Sent', rejected: 'Rejected', stale: 'Not sent', expired: 'Expired', failed: 'Not sent', unknown: 'Check ticket', sending: 'Sending' };

function draftCard(proposal) {
  const hours = Math.max(1, Math.round((Date.parse(proposal.expiresAt) - Date.now()) / 3_600_000));
  const approve = el('button', { type: 'button', class: 'primary', text: 'Approve and send', 'data-focus': `approve-${proposal.id}` });
  const reject = el('button', { type: 'button', text: 'Reject', 'data-focus': `reject-${proposal.id}` });
  const decide = async (action, button) => {
    if (busy) return;
    busy = true;
    approve.disabled = reject.disabled = true;
    button.textContent = action === 'approve' ? 'Sending' : 'Rejecting';
    const notice = $('queue-notice');
    try {
      const response = await fetch(`/api/proposals/${encodeURIComponent(proposal.id)}/${action}`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
        body: '{}',
      });
      const result = await response.json();
      notice.textContent = result.message ?? 'The server refused the request.';
      notice.classList.toggle('failure', !result.ok);
    } catch {
      notice.textContent = 'Lost the connection. The draft will show its real status once the server answers.';
      notice.classList.add('failure');
    }
    busy = false;
    drawnQueue = '';
    lastText = '';
    await refresh();
    $('queue-heading').focus();
  };
  approve.addEventListener('click', () => decide('approve', approve));
  reject.addEventListener('click', () => decide('reject', reject));

  return el('article', { class: 'draft' },
    el('div', { class: 'draft-title' },
      el('h3', { text: `Reply to ${proposal.ticketId}` }),
      el('span', { class: 'quiet', text: `proposed ${clock(proposal.createdAt).slice(0, 5)}, expires in ${hours} h` }),
    ),
    el('p', { class: 'draft-subject' }, marked(proposal.ticketSubject)),
    proposal.replyingTo && [el('p', { class: 'label', text: 'The customer wrote' }), el('p', { class: 'asked' }, marked(proposal.replyingTo))],
    el('p', { class: 'label', text: 'The assistant proposes' }),
    el('p', { class: 'reply', text: proposal.body }),
    proposal.warnings.length > 0 && el('ul', { class: 'warnings' }, proposal.warnings.map(text => el('li', { text }))),
    el('div', { class: 'actions' }, approve, reject),
    el('p', { class: 'hint', text: 'Sent exactly as shown, once. Not sent if the ticket changes first.' }),
  );
}

function drawQueue() {
  const signature = JSON.stringify([state.writes, state.proposals]);
  if (signature === drawnQueue) return;
  drawnQueue = signature;
  const focused = document.activeElement?.dataset?.focus;

  const pending = state.proposals.filter(proposal => proposal.status === 'pending');
  const decided = state.proposals.filter(proposal => proposal.status !== 'pending').slice(0, 8);
  $('pending').replaceChildren(...(pending.length
    ? pending.map(draftCard)
    : [el('p', { class: 'empty', text: state.writes === 'approval'
      ? 'Nothing to decide. When the assistant drafts a reply it waits here, and nothing is sent until you approve it.'
      : 'Replies are off. Start the server with SUPPORT_WRITES=approval to let the assistant draft them.' })]));

  $('decided').replaceChildren(...(decided.length
    ? [el('h3', { text: 'Decided' }), el('ul', {}, decided.map(proposal => el('li', { class: `kind-${RESULT_KIND[proposal.status]}` },
      el('span', { text: `${proposal.ticketId} ${proposal.ticketSubject}` }),
      el('span', { text: RESULT_WORD[proposal.status] }),
      proposal.result && el('span', { text: proposal.result }),
    )))]
    : []));

  if (focused) document.querySelector(`[data-focus="${focused}"]`)?.focus();
}

/* ---------- loading ---------- */

function draw() {
  drawHeader();
  drawFilters();
  drawList();
  drawQueue();
  firstDraw = false;
}

function askForKey(message) {
  clearTimeout(timer);
  sessionStorage.removeItem('operatorKey');
  $('shell').hidden = true;
  $('gate').hidden = false;
  $('key-error').textContent = message;
  $('key').focus();
}

async function refresh() {
  clearTimeout(timer);
  try {
    const response = await fetch('/api/state', { headers: { Authorization: `Bearer ${key}` } });
    if (response.status === 401) return askForKey(state || lastText ? 'The key changed. Enter the current one.' : 'That key was not accepted.');
    if (!response.ok) throw new Error('unavailable');
    const text = await response.text();
    $('gate').hidden = true;
    $('shell').hidden = false;
    sessionStorage.setItem('operatorKey', key);
    if (text !== lastText) {
      lastText = text;
      state = JSON.parse(text);
      draw();
    }
    $('live').textContent = 'Live';
    $('live').classList.remove('down');
  } catch {
    $('live').textContent = 'Connection lost, retrying';
    $('live').classList.add('down');
  }
  timer = setTimeout(refresh, 1500);
}

$('key-form').addEventListener('submit', event => {
  event.preventDefault();
  key = $('key').value.trim();
  $('key').value = '';
  refresh();
});

narrow.addEventListener('change', () => {
  chosenByPerson = false;
  selected = null;
  drawnDetail = null;
  if (state) drawList();
});

// The key arrives in the fragment, which is never sent to a server, then leaves the address bar.
function start() {
  const given = new URLSearchParams(location.hash.slice(1)).get('key');
  if (given) history.replaceState(null, '', location.pathname);
  key = given ?? sessionStorage.getItem('operatorKey') ?? '';
  if (key) refresh();
  else askForKey('');
}
addEventListener('hashchange', start);
start();
