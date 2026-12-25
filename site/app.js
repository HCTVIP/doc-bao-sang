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
const state = { view: View.Edition, dates: [], months: [], date: '', edition: null, source: '', topic: ALL, query: '' };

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
  // Mở ngay trong tab này để nút Quay lại của trình duyệt đưa về đúng chỗ đang đọc.
  const link = el('a', { href: item.url, rel: 'noreferrer' }, ...children);
  if (read.has(item.url)) link.classList.add('read');
  const mark = () => { markRead(item.url, link); rememberPlace(); };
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
  return state.edition.items.filter(item => (!state.source || item.source === state.source) && matches(searchable(`${item.title} ${item.summary ?? ''} ${item.code ?? ''} ${item.source}`)));
}

function renderTopics(entries) {
  $('topics').replaceChildren(...entries.map(([topic, count]) =>
    el('button', { type: 'button', ariaPressed: String(topic === state.topic), onclick: () => selectTopic(topic) },
      topic, count !== undefined && el('span', { textContent: count }))));
}

// Mỗi nguồn chỉ có vài chuyên mục; chỉ cho chọn những mục có tin để bộ lọc không ra kết quả rỗng.
function topicsFor(source) {
  return [...new Set((state.edition?.sources ?? []).filter(({ name }) => !source || name === source).map(({ topic }) => topic))];
}

function searchAllMonths() {
  $('from').value = state.months.at(-1);
  $('to').value = state.months[0];
  setView(View.Archive);
}

function emptyArchive() {
  const all = $('from').value === state.months.at(-1) && $('to').value === state.months[0];
  return [el('p', { className: 'empty', textContent: 'Không có tin nào khớp với bộ lọc.' }),
    !all && el('button', { type: 'button', className: 'action', textContent: 'Tìm trong cả 5 năm', onclick: searchAllMonths })].filter(Boolean);
}

function renderEdition() {
  if (!state.edition) return;
  const found = matching();
  const groups = topicsOf(found);
  if (state.topic !== ALL && !groups.some(([topic]) => topic === state.topic)) groups.push([state.topic, []]);
  renderTopics([[ALL, found.length], ...groups.map(([topic, list]) => [topic, list.length])]);

  const items = state.topic === ALL ? found : found.filter(item => item.topic === state.topic);
  const body = !items.length ? el('p', { className: 'empty', textContent: state.query ? `Không có tin nào khớp với “${state.query}”.` : 'Số báo này chưa có tin phù hợp với bộ lọc.' })
    : state.topic === ALL && !state.query && !state.source ? renderFront(items) : renderList(items);
  $('content').replaceChildren(body);
  if (state.months.length && (state.query || !items.length)) {
    $('content').append(el('button', { type: 'button', className: 'action', textContent: 'Tìm tiếp trong lưu trữ 5 năm', onclick: searchAllMonths }));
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

async function renderArchiveFromApi(shown) {
  const run = ++archiveRun;
  const status = el('p', { className: 'status', role: 'status', textContent: 'Đang tìm…' });
  const list = el('ul', { className: 'results' });
  const more = el('button', { type: 'button', className: 'action', textContent: 'Xem thêm', hidden: true, onclick: load });
  $('content').replaceChildren(status, list, more);

  async function load() {
    const params = new URLSearchParams({ q: state.query, limit: RESULTS_STEP, offset: list.children.length });
    for (const [name, value] of archiveFilters()) params.set(name, value);
    more.disabled = true;
    try {
      const { total, items } = await getJson(`${API}/articles?${params}`);
      if (run !== archiveRun) return; // bộ lọc đã đổi trong lúc tải
      list.append(...items.map(resultRow));
      status.textContent = `${total.toLocaleString('vi-VN')} kết quả`;
      more.hidden = list.children.length >= total;
      if (!total) $('content').append(...emptyArchive());
    } catch (error) {
      console.error(error);
      if (run !== archiveRun) return;
      status.textContent = 'Không tải được kết quả, hãy thử lại.';
      more.hidden = false;
    }
    more.disabled = false;
  }
  do await load(); while (run === archiveRun && !more.hidden && list.children.length < shown && !status.textContent.startsWith('Không'));
}

async function renderArchive(shown) {
  if (API) return renderArchiveFromApi(shown);
  const run = ++archiveRun;
  const matches = matcher();
  const { source } = state;
  const topic = state.topic === ALL ? '' : state.topic;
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
  if (!found.length) $('content').append(...emptyArchive());
}

async function render({ push = false, shown = 0 } = {}) {
  const archive = state.view === View.Archive;
  archiveRun++;
  $('days').hidden = $('edition').hidden = archive;
  $('range').hidden = !archive;
  $('view-edition').ariaPressed = String(!archive);
  $('view-archive').ariaPressed = String(archive);
  $('search').placeholder = archive ? 'Tìm trong lưu trữ' : 'Tìm trong số báo này';
  $('source').value = state.source;
  $('reset').hidden = !(state.source || state.query || state.topic !== ALL
    || (archive ? $('from').value !== defaultFrom() || $('to').value !== state.months[0] : state.date !== state.dates[0]));
  saveToUrl(push);
  if (!archive) return renderEdition();
  renderTopics([ALL, ...topicsFor(state.source)].map(topic => [topic]));
  resultLimit = Math.max(RESULTS_STEP, shown);
  await renderArchive(shown);
}

function setView(view) {
  state.view = view;
  render({ push: true });
  window.scrollTo({ top: 0 });
}

const defaultFrom = () => state.months[Math.min(DEFAULT_MONTHS, state.months.length) - 1];
function resetFilters() {
  $('from').value = defaultFrom();
  $('to').value = state.months[0];
  $('search').value = state.query = state.source = '';
  state.topic = ALL;
  state.date = state.dates[0];
}

// Bộ lọc nằm trên địa chỉ trang: tải lại, gửi link hay bấm Quay lại đều giữ nguyên.
function archiveFilters() {
  return [['from', $('from').value], ['to', $('to').value], ['source', state.source], ['topic', state.topic === ALL ? '' : state.topic]]
    .filter(([, value]) => value);
}
function rememberPlace() {
  history.replaceState({ y: window.scrollY, shown: document.querySelectorAll('.results > li').length }, '');
}
function saveToUrl(push) {
  const archive = state.view === View.Archive;
  const params = new URLSearchParams(archive ? { xem: View.Archive } : {});
  for (const [name, value] of archiveFilters()) if (archive || !['from', 'to'].includes(name)) params.set(name, value);
  if (!archive && state.date !== state.dates[0]) params.set('ngay', state.date);
  if (state.query) params.set('q', state.query);
  const url = params.size ? `?${params}` : location.pathname;
  if (new URL(url, location.href).href === location.href) return;
  if (push) {
    rememberPlace();
    history.pushState(null, '', url);
  } else {
    history.replaceState(null, '', url);
  }
}
function loadFromUrl() {
  const params = new URLSearchParams(location.search);
  const has = (id, value) => value && [...$(id).options].some(option => option.value === value);
  resetFilters();
  $('search').value = state.query = params.get('q') ?? '';
  state.view = params.get('xem') === View.Archive ? View.Archive : View.Edition;
  for (const name of ['from', 'to']) if (has(name, params.get(name))) $(name).value = params.get(name);
  if (has('source', params.get('source'))) state.source = params.get('source');
  if (has('date', params.get('ngay'))) state.date = params.get('ngay');
  return params.get('topic');
}

// Dựng lại trang theo địa chỉ, rồi cuộn về chỗ người đọc đã rời đi.
async function restore() {
  const place = history.state;
  const topic = loadFromUrl();
  if (!await loadEdition()) return;
  if (topicsFor(state.source).includes(topic)) state.topic = topic;
  await render({ shown: place?.shown ?? 0 });
  window.scrollTo({ top: place?.y ?? 0 });
}

function selectTopic(topic) {
  state.topic = topic;
  render({ push: true });
  $('topics').querySelector('[aria-pressed="true"]')?.scrollIntoView({ block: 'nearest', inline: 'center' });
  if (window.scrollY > $('topics').offsetTop) window.scrollTo({ top: $('content').offsetTop - $('topics').offsetHeight });
}

async function getJson(path, cache = 'no-cache') {
  const response = await fetch(path, { cache });
  if (!response.ok) throw new Error(`${path}: ${response.status}`);
  return response.json();
}

// Trả về false khi người đọc đã chuyển sang ngày khác trong lúc tải.
async function loadEdition() {
  const { date } = state;
  const position = state.dates.indexOf(date);
  $('date').value = date;
  $('older').disabled = position === state.dates.length - 1;
  $('newer').disabled = position === 0;
  const edition = await getJson(API ? `${API}/editions/${date}` : `data/${date}.json`);
  if (state.date !== date) return false;
  state.edition = edition;
  const failed = edition.sources.filter(source => !source.ok).map(source => `${source.name} (${source.topic})`);
  $('warning').hidden = !failed.length;
  $('warning').textContent = `Lần cập nhật gần nhất không lấy được tin từ: ${failed.join(', ')}.`;
  $('edition').textContent = `${longDate.format(noon(date))}. ${edition.items.length} tin, cập nhật lúc ${clock.format(new Date(edition.updated))}`;
  return true;
}

function showError(error) {
  console.error(error);
  $('edition').textContent = '';
  $('content').replaceChildren(el('p', { className: 'empty', textContent: 'Không tải được số báo. Hãy kiểm tra mạng rồi tải lại trang.' }));
}
async function openEdition(date) {
  state.date = date;
  try {
    if (await loadEdition()) await render({ push: true });
  } catch (error) {
    showError(error);
  }
}
const step = offset => openEdition(state.dates[state.dates.indexOf(state.date) + offset]);

$('older').onclick = () => step(1);
$('newer').onclick = () => step(-1);
$('date').onchange = event => openEdition(event.target.value);
let typing;
$('search').oninput = event => {
  state.query = event.target.value.trim();
  state.topic = ALL; // từ khoá tìm trên mọi chuyên mục, không kẹt trong mục đang chọn
  clearTimeout(typing);
  typing = setTimeout(() => render(), 200);
};
$('view-edition').onclick = () => setView(View.Edition);
$('view-archive').onclick = () => setView(View.Archive);
$('filters').onsubmit = event => event.preventDefault();
$('source').onchange = event => {
  state.source = event.target.value;
  if (!topicsFor(state.source).includes(state.topic)) state.topic = ALL;
  render({ push: true });
};
for (const name of ['from', 'to']) {
  $(name).onchange = event => {
    if ($('from').value > $('to').value) $(name === 'from' ? 'to' : 'from').value = event.target.value;
    render({ push: true });
  };
}
$('reset').onclick = () => {
  const { date } = state;
  resetFilters();
  if (date === state.date) render({ push: true });
  else openEdition(state.date);
};
window.addEventListener('popstate', () => restore().catch(showError));
window.addEventListener('pagehide', rememberPlace);

try {
  history.scrollRestoration = 'manual';
  const index = await getJson(API ? `${API}/index` : 'data/index.json');
  state.dates = index.dates;
  state.months = index.months;
  for (const name of ['from', 'to']) {
    $(name).append(...state.months.map(month => el('option', { value: month, textContent: month.split('-').reverse().join('/') })));
  }
  $('source').append(el('option', { value: '', textContent: 'Tất cả nguồn' }), ...index.sources.map(value => el('option', { value, textContent: value })));
  $('date').append(...state.dates.map(date => el('option', { value: date, textContent: shortDate.format(noon(date)) })));
  await restore();
} catch (error) {
  showError(error);
}
