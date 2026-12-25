const Kind = Object.freeze({ News: 'rss', Document: 'documents' });
const ALL = 'Tất cả';
const PER_SECTION = 6;
const DOCUMENTS_ON_FRONT = 8;
const READ_KEY = 'read-links';
const READ_LIMIT = 1000;

const $ = id => document.getElementById(id);
const state = { dates: [], edition: null, topic: ALL, query: '' };

const longDate = new Intl.DateTimeFormat('vi-VN', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric', timeZone: 'Asia/Ho_Chi_Minh' });
const shortDate = new Intl.DateTimeFormat('vi-VN', { weekday: 'short', day: '2-digit', month: '2-digit', year: 'numeric', timeZone: 'Asia/Ho_Chi_Minh' });
const dayMonth = new Intl.DateTimeFormat('vi-VN', { day: '2-digit', month: '2-digit', timeZone: 'Asia/Ho_Chi_Minh' });
const clock = new Intl.DateTimeFormat('vi-VN', { hour: '2-digit', minute: '2-digit', timeZone: 'Asia/Ho_Chi_Minh' });
const noon = date => new Date(`${date}T12:00:00+07:00`);

// Tìm được cả khi gõ không dấu.
const fold = text => text.toLowerCase().normalize('NFD').replace(/\p{M}/gu, '').replaceAll('đ', 'd');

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

function matching() {
  const words = fold(state.query).split(/\s+/).filter(Boolean);
  return state.edition.items.filter(item => {
    const text = fold(`${item.title} ${item.summary ?? ''} ${item.code ?? ''} ${item.source}`);
    return words.every(word => text.includes(word));
  });
}

function render() {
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
}

function selectTopic(topic) {
  state.topic = topic;
  render();
  $('topics').querySelector('[aria-pressed="true"]')?.scrollIntoView({ block: 'nearest', inline: 'center' });
  if (window.scrollY > $('topics').offsetTop) window.scrollTo({ top: $('content').offsetTop - $('topics').offsetHeight });
}

async function getJson(path) {
  const response = await fetch(path, { cache: 'no-cache' });
  if (!response.ok) throw new Error(`${path}: ${response.status}`);
  return response.json();
}

async function openEdition(date) {
  const position = state.dates.indexOf(date);
  $('date').value = date;
  $('older').disabled = position === state.dates.length - 1;
  $('newer').disabled = position === 0;
  const edition = await getJson(`data/${date}.json`);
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
$('search').oninput = event => {
  state.query = event.target.value.trim();
  if (state.edition) render();
};

try {
  state.dates = (await getJson('data/index.json')).dates;
  $('date').append(...state.dates.map(date => el('option', { value: date, textContent: shortDate.format(noon(date)) })));
  await openEdition(state.dates[0]);
} catch (error) {
  showError(error);
}
