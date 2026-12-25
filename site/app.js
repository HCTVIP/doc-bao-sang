const Kind = Object.freeze({ News: 'rss', Document: 'documents' });
const View = Object.freeze({ Edition: 'so-bao', Archive: 'luu-tru' });
const ALL = 'Tất cả';
const PER_SECTION = 6;
const DOCUMENTS_ON_FRONT = 8;
const READ_KEY = 'read-links';
const READ_LIMIT = 1000;
const RESULTS_STEP = 100;
// Bản chạy trên máy chủ có API; bản tĩnh trên GitHub Pages thì đọc thẳng các file JSON.
const API = document.querySelector('meta[name="api"]')?.content;
const PARALLEL_MONTHS = 6;
const DEFAULT_MONTHS = 3;

const $ = id => document.getElementById(id);
const state = { view: View.Edition, dates: [], months: [], edition: null, topic: ALL, query: '' };

const longDate = new Intl.DateTimeFormat('vi-VN', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric', timeZone: 'Asia/Ho_Chi_Minh' });
const shortDate = new Intl.DateTimeFormat('vi-VN', { weekday: 'short', day: '2-digit', month: '2-digit', year: 'numeric', timeZone: 'Asia/Ho_Chi_Minh' });
const dayMonth = new Intl.DateTimeFormat('vi-VN', { day: '2-digit', month: '2-digit', timeZone: 'Asia/Ho_Chi_Minh' });
const fullDate = new Intl.DateTimeFormat('vi-VN', { day: '2-digit', month: '2-digit', year: 'numeric', timeZone: 'Asia/Ho_Chi_Minh' });
const clock = new Intl.DateTimeFormat('vi-VN', { hour: '2-digit', minute: '2-digit', timeZone: 'Asia/Ho_Chi_Minh' });
const noon = date => new Date(`${date}T12:00:00+07:00`);

// So theo từ nguyên vẹn, riêng từ cuối được gõ dở. Gõ không dấu thì bỏ qua dấu, gõ có dấu thì phân biệt dấu.
const words = text => ` ${text.toLowerCase().normalize('NFC').replace(/[^\p{L}\p{N}]+/gu, ' ').trim()} `;
const fold = text => text.normalize('NFD').replace(/\p{M}/gu, '').replaceAll('đ', 'd');
const searchable = text => { const exact = words(text); return { exact, folded: fold(exact) }; };

function loadRead() {
  try { return new Set(JSON.parse(localStorage.getItem(READ_KEY)) ?? []); } catch { return new Set(); }
}
const read = loadRead();
function markRead(url, element) {
  read.add(url);
  element.classList.add('read');
  try { localStorage.setItem(READ_KEY, JSON.stringify([...read].slice(-READ_LIMIT))); } catch { /* bộ nhớ bị chặn thì bỏ qua */ }
}

// Nội dung từ nguồn ngoài luôn đi qua textContent, không dùng innerHTML.
function el(tag, props = {}, ...children) {
  const node = Object.assign(document.createElement(tag), props);
  node.append(...children.filter(Boolean));
  return node;
}

function externalLink(item, ...children) {
  const link = el('a', { href: item.url, target: '_blank', rel: 'noopener noreferrer' }, ...children);
  if (read.has(item.url)) link.classList.add('read');
  const mark = () => markRead(item.url, link);
  link.addEventListener('click', mark);
  link.addEventListener('auxclick', event => event.button === 1 && mark());
  return link;
}

function story(item, { lead = false, summary = lead } = {}) {
  const published = new Date(item.published);
  const image = item.image && el('img', { src: item.image, alt: '', loading: lead ? 'eager' : 'lazy' });
  const link = externalLink(item, image, el('div', {},
    el('h3', { textContent: item.title }),
    summary && item.summary && el('p', { className: 'summary', textContent: item.summary }),
    el('p', { className: 'meta', textContent: `${item.source}, ${clock.format(published)} ${dayMonth.format(published)}` })));
  link.classList.add('story');
  link.classList.toggle('lead', lead && Boolean(image));
  link.classList.toggle('plain', !image);
  image?.addEventListener('error', () => {
    image.remove();
    link.classList.remove('lead');
    link.classList.add('plain');
  });
  return link;
}

function documentList(items) {
  return el('ul', {}, ...items.map(item => el('li', {}, externalLink(item,
    el('div', { className: 'code' }, el('b', { textContent: item.code }), el('span', { textContent: dayMonth.format(new Date(item.published)) })),
    el('p', { className: 'title', textContent: item.title })))));
}

function sectionHead(topic, total, shown, unit = 'tin') {
  return el('div', { className: 'section-head' },
    el('h2', { textContent: topic }),
    total > shown && el('button', { type: 'button', className: 'more', textContent: `Xem cả ${total} ${unit}`, onclick: () => selectTopic(topic) }));
}

function topicsOf(items) {
  // Giữ thứ tự chuyên mục như trong sources.json.
  const order = [...new Set(state.edition.sources.map(source => source.topic))];
  return order.map(topic => [topic, items.filter(item => item.topic === topic)]).filter(([, list]) => list.length);
}

function renderFront(items) {
  const news = items.filter(item => item.type === Kind.News);
  const documents = items.filter(item => item.type === Kind.Document);
  const groups = topicsOf(news);
  const lead = groups.flatMap(([, list]) => list).find(item => item.image) ?? news[0];
  const column = el('div', {}, lead && story(lead, { lead: true }));
  for (const [topic, list] of groups) {
    const rest = list.filter(item => item !== lead);
    if (!rest.length) continue;
    const shown = rest.slice(0, PER_SECTION);
    column.append(el('section', { className: 'section' },
      sectionHead(topic, list.length, shown.length + (list.length - rest.length)),
      el('div', { className: 'grid' }, ...shown.map(item => story(item)))));
  }
  const aside = documents.length && el('aside', { className: 'documents' },
    sectionHead(documents[0].topic, documents.length, DOCUMENTS_ON_FRONT, 'văn bản'),
    documentList(documents.slice(0, DOCUMENTS_ON_FRONT)));
  return el('div', { className: aside ? 'front' : '' }, column, aside);
}

function renderList(items) {
  const news = items.filter(item => item.type === Kind.News);
  const documents = items.filter(item => item.type === Kind.Document);
  return el('div', {},
    news.length && el('div', { className: 'grid' }, ...news.map(item => story(item, { summary: true }))),
    documents.length && el('div', { className: `documents full${news.length ? ' section' : ''}` }, documentList(documents)));
}

function matcher() {
  const query = words(state.query).trim();
  const field = fold(query) === query ? 'folded' : 'exact';
  const parts = query.split(' ').filter(Boolean).map((word, index, all) => index === all.length - 1 ? ` ${word}` : ` ${word} `);
  return text => parts.every(part => text[field].includes(part));
}

function matching() {
  const matches = matcher();
  return state.edition.items.filter(item => matches(searchable(`${item.title} ${item.summary ?? ''} ${item.code ?? ''} ${item.source}`)));
}

function renderEdition() {
  if (!state.edition) return;
  const found = matching();
  const groups = topicsOf(found);
  if (state.topic !== ALL && !groups.some(([topic]) => topic === state.topic)) groups.push([state.topic, []]);

  $('topics').replaceChildren(...[[ALL, found], ...groups].map(([topic, list]) =>
    el('button', { type: 'button', ariaPressed: String(topic === state.topic), onclick: () => selectTopic(topic) },
      topic, el('span', { textContent: list.length }))));

  const items = state.topic === ALL ? found : found.filter(item => item.topic === state.topic);
  const body = !items.length ? el('p', { className: 'empty', textContent: state.query ? `Không có tin nào khớp với “${state.query}”.` : 'Chưa có tin trong mục này.' })
    : state.topic === ALL && !state.query ? renderFront(items) : renderList(items);
  $('content').replaceChildren(body);
  if (state.query && state.months.length) {
    body.append(el('button', { type: 'button', className: 'action', textContent: 'Tìm từ khoá này trong lưu trữ', onclick: () => {
      $('from').value = state.months.at(-1);
      $('to').value = state.months[0];
      setView(View.Archive);
    } }));
  }
}

// ---- Lưu trữ: mỗi tháng một file, chỉ tải các tháng nằm trong khoảng đã chọn ----
const monthCache = new Map();
let archiveRun = 0;
let resultLimit = RESULTS_STEP;

function loadMonth(month) {
  if (!monthCache.has(month)) {
    const request = getJson(`data/archive/${month}.json`, 'default').then(rows => {
      for (const row of rows) row.text = searchable(`${row.title} ${row.code ?? ''}`);
      return rows;
    });
    request.catch(() => monthCache.delete(month)); // để lần sau thử tải lại
    monthCache.set(month, request);
  }
  return monthCache.get(month);
}

function resultRow(item) {
  const date = new Date(item.published);
  return el('li', {}, externalLink(item,
    el('time', { dateTime: item.published, textContent: fullDate.format(date) }),
    el('div', {},
      el('p', { className: 'title', textContent: item.title }),
      el('p', { className: 'meta', textContent: [item.code, item.source, item.topic].filter(Boolean).join(', ') }))));
}

async function renderArchiveFromApi() {
  const run = ++archiveRun;
  const status = el('p', { className: 'status', role: 'status', textContent: 'Đang tìm…' });
  const list = el('ul', { className: 'results' });
  const more = el('button', { type: 'button', className: 'action', textContent: 'Xem thêm', hidden: true, onclick: load });
  $('content').replaceChildren(status, list, more);

  async function load() {
    const params = new URLSearchParams({ q: state.query, limit: RESULTS_STEP, offset: list.children.length });
    for (const name of FILTERS) if ($(name).value) params.set(name, $(name).value);
    more.disabled = true;
    try {
      const { total, items } = await getJson(`${API}/articles?${params}`);
      if (run !== archiveRun) return; // bộ lọc đã đổi trong lúc tải
      list.append(...items.map(resultRow));
      status.textContent = `${total.toLocaleString('vi-VN')} kết quả`;
      more.hidden = list.children.length >= total;
    } catch (error) {
      console.error(error);
      if (run !== archiveRun) return;
      status.textContent = 'Không tải được kết quả, hãy thử lại.';
      more.hidden = false;
    }
    more.disabled = false;
  }
  await load();
}

async function renderArchive() {
  if (API) return renderArchiveFromApi();
  const run = ++archiveRun;
  const matches = matcher();
  const [source, topic] = [$('source').value, $('topic').value];
  const months = state.months.filter(month => month >= $('from').value && month <= $('to').value);
  const found = [];
  const status = el('p', { className: 'status', role: 'status' });
  const list = el('ul', { className: 'results' });
  const more = el('button', { type: 'button', className: 'action', textContent: 'Xem thêm', hidden: true, onclick: () => { resultLimit += RESULTS_STEP; draw(true); } });
  let failed = 0;
  let loaded = 0;

  function draw(done) {
    list.append(...found.slice(list.children.length, resultLimit).map(resultRow));
    more.hidden = found.length <= list.children.length;
    status.textContent = `${found.length.toLocaleString('vi-VN')} kết quả`
      + (done ? '' : `, đang tìm ${loaded}/${months.length} tháng…`)
      + (failed ? `. Không tải được ${failed} tháng, hãy thử lại.` : '');
  }

  $('content').replaceChildren(status, list, more);
  for (let start = 0; start < months.length; start += PARALLEL_MONTHS) {
    draw(false);
    const batch = await Promise.allSettled(months.slice(start, start + PARALLEL_MONTHS).map(loadMonth));
    if (run !== archiveRun) return; // bộ lọc đã đổi trong lúc tải
    for (const result of batch) {
      loaded++;
      if (result.status === 'rejected') { failed++; continue; }
      for (const row of result.value) {
        if ((!source || row.source === source) && (!topic || row.topic === topic) && matches(row.text)) found.push(row);
      }
    }
  }
  draw(true);
}

function render() {
  const archive = state.view === View.Archive;
  archiveRun++;
  $('days').hidden = $('topics').hidden = $('edition').hidden = archive;
  $('filters').hidden = !archive;
  $('view-edition').ariaPressed = String(!archive);
  $('view-archive').ariaPressed = String(archive);
  $('search').placeholder = archive ? 'Tìm trong lưu trữ' : 'Tìm trong số báo này';
  saveToUrl();
  if (archive) {
    resultLimit = RESULTS_STEP;
    renderArchive();
  } else {
    renderEdition();
  }
}

function setView(view) {
  state.view = view;
  render();
}

function resetFilters() {
  $('from').value = state.months[Math.min(DEFAULT_MONTHS, state.months.length) - 1];
  $('to').value = state.months[0];
  $('source').value = $('topic').value = '';
}

// Giữ bộ lọc trên địa chỉ trang để tải lại hoặc gửi link vẫn còn.
const FILTERS = ['from', 'to', 'source', 'topic'];
function saveToUrl() {
  const params = new URLSearchParams();
  if (state.view === View.Archive) {
    params.set('xem', View.Archive);
    for (const name of FILTERS) if ($(name).value) params.set(name, $(name).value);
  }
  if (state.query) params.set('q', state.query);
  history.replaceState(null, '', params.size ? `?${params}` : location.pathname);
}
function loadFromUrl() {
  const params = new URLSearchParams(location.search);
  state.query = params.get('q') ?? '';
  $('search').value = state.query;
  if (params.get('xem') !== View.Archive) return;
  state.view = View.Archive;
  for (const name of FILTERS) {
    const value = params.get(name);
    if (value && [...$(name).options].some(option => option.value === value)) $(name).value = value;
  }
}

function selectTopic(topic) {
  state.topic = topic;
  render();
  $('topics').querySelector('[aria-pressed="true"]')?.scrollIntoView({ block: 'nearest', inline: 'center' });
  if (window.scrollY > $('topics').offsetTop) window.scrollTo({ top: $('content').offsetTop - $('topics').offsetHeight });
}

async function getJson(path, cache = 'no-cache') {
  const response = await fetch(path, { cache });
  if (!response.ok) throw new Error(`${path}: ${response.status}`);
  return response.json();
}

async function openEdition(date) {
  const position = state.dates.indexOf(date);
  $('date').value = date;
  $('older').disabled = position === state.dates.length - 1;
  $('newer').disabled = position === 0;
  const edition = await getJson(API ? `${API}/editions/${date}` : `data/${date}.json`);
  if ($('date').value !== date) return; // người đọc đã chuyển sang ngày khác
  state.edition = edition;
  const failed = edition.sources.filter(source => !source.ok).map(source => `${source.name} (${source.topic})`);
  $('warning').hidden = !failed.length;
  $('warning').textContent = `Lần cập nhật gần nhất không lấy được tin từ: ${failed.join(', ')}.`;
  $('edition').textContent = `${longDate.format(noon(date))}. ${edition.items.length} tin, cập nhật lúc ${clock.format(new Date(edition.updated))}`;
  render();
}

function showError(error) {
  console.error(error);
  $('edition').textContent = '';
  $('content').replaceChildren(el('p', { className: 'empty', textContent: 'Không tải được số báo. Hãy kiểm tra mạng rồi tải lại trang.' }));
}
const open = date => openEdition(date).catch(showError);
const step = offset => open(state.dates[state.dates.indexOf($('date').value) + offset]);

$('older').onclick = () => step(1);
$('newer').onclick = () => step(-1);
$('date').onchange = event => open(event.target.value);
let typing;
$('search').oninput = event => {
  state.query = event.target.value.trim();
  state.topic = ALL; // từ khoá tìm trên mọi chuyên mục, không kẹt trong mục đang chọn
  clearTimeout(typing);
  typing = setTimeout(render, 200);
};
$('view-edition').onclick = () => setView(View.Edition);
$('view-archive').onclick = () => setView(View.Archive);
$('filters').onsubmit = event => event.preventDefault();
$('filters').onchange = event => {
  if ($('from').value > $('to').value) $(event.target.id === 'from' ? 'to' : 'from').value = event.target.value;
  render();
};
$('reset').onclick = event => {
  event.preventDefault();
  $('search').value = state.query = '';
  resetFilters();
  render();
};

try {
  const index = await getJson(API ? `${API}/index` : 'data/index.json');
  state.dates = index.dates;
  state.months = index.months;
  for (const name of ['from', 'to']) {
    $(name).append(...state.months.map(month => el('option', { value: month, textContent: month.split('-').reverse().join('/') })));
  }
  for (const name of ['source', 'topic']) {
    $(name).append(el('option', { value: '', textContent: ALL }), ...index[`${name}s`].map(value => el('option', { value, textContent: value })));
  }
  resetFilters();
  loadFromUrl();
  $('date').append(...state.dates.map(date => el('option', { value: date, textContent: shortDate.format(noon(date)) })));
  await openEdition(state.dates[0]);
} catch (error) {
  showError(error);
}
