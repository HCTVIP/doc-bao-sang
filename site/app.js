const Kind = Object.freeze({ News: 'rss', Document: 'documents' });
const Block = Object.freeze({ Text: 'text', Heading: 'heading', Quote: 'quote', Item: 'item', Image: 'image', Table: 'table', File: 'file' });
const Period = Object.freeze({ Latest: 'moi-nhat', All: '5-nam', Custom: 'chon-ngay' });
const Theme = Object.freeze({ Light: 'light', Dark: 'dark' });
const View = Object.freeze({ List: '', Gold: 'gia-vang' });
const OLDER_DAYS = 30;
const HEADLINES = ['Thời sự', 'Thế giới', 'Kinh doanh', 'Chính trị', 'Kinh tế', 'Chỉ đạo điều hành']; // chuyên mục được lên đầu trang nhất
const GOLD_NEWS = 8;
const HISTORY_DAYS = 10;
const HISTORY_SHOP = 'PNJ'; // cùng nơi niêm yết với lịch sử giá trong gold.py
const PER_SECTION = 5;
const DOCUMENTS_ON_FRONT = 8;
const LATEST_ON_FRONT = 9;
const RELATED = 6;
const RESULTS_STEP = 100;
const PARALLEL_MONTHS = 6;
const PARALLEL_PREVIEWS = 4;
const DENSE_DAY = 4; // từ chừng này tin mỗi ngày trở lên thì chia kết quả theo ngày
const READ_KEY = 'read-links';
const READ_LIMIT = 1000;
// Bản chạy trên máy chủ có API; bản tĩnh trên GitHub Pages thì đọc thẳng các file JSON.
const API = document.querySelector('meta[name="api"]')?.content;

const $ = id => document.getElementById(id);
const DEFAULTS = Object.freeze({ period: Period.Latest, from: '', to: '', source: '', topic: '', query: '', article: '', view: View.List });
const state = { ...DEFAULTS };
const index = { dates: [], months: [], sources: [], topics: [] };
let edition = null;

const VN = { timeZone: 'Asia/Ho_Chi_Minh' };
const longDate = new Intl.DateTimeFormat('vi-VN', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric', ...VN });
const dayMonth = new Intl.DateTimeFormat('vi-VN', { day: '2-digit', month: '2-digit', ...VN });
const fullDate = new Intl.DateTimeFormat('vi-VN', { day: '2-digit', month: '2-digit', year: 'numeric', ...VN });
const clock = new Intl.DateTimeFormat('vi-VN', { hour: '2-digit', minute: '2-digit', ...VN });
const isoDay = new Intl.DateTimeFormat('en-CA', { year: 'numeric', month: '2-digit', day: '2-digit', ...VN });
const noon = date => new Date(`${date}T12:00:00+07:00`);
const daysAgo = days => isoDay.format(Date.now() - days * 86400000);
const number = value => value.toLocaleString('vi-VN');

// So theo từ nguyên vẹn, riêng từ cuối được gõ dở. Gõ không dấu thì bỏ qua dấu, gõ có dấu thì phân biệt dấu.
const words = text => ` ${text.toLowerCase().normalize('NFC').replace(/[^\p{L}\p{N}]+/gu, ' ').trim()} `;
const fold = text => text.normalize('NFD').replace(/\p{M}/gu, '').replaceAll('đ', 'd');
function matcher() {
  const query = words(state.query).trim();
  if (state.query && !query) return () => false;
  const ignoreAccents = fold(query) === query;
  const parts = query.split(' ').filter(Boolean).map((word, i, all) => i === all.length - 1 ? ` ${word}` : ` ${word} `);
  return row => {
    if (!parts.length) return true;
    row.exact ??= words(`${row.title} ${row.code ?? ''}`);
    const text = ignoreAccents ? row.folded ??= fold(row.exact) : row.exact;
    return parts.every(part => text.includes(part));
  };
}

async function getJson(path, cache = 'no-cache') {
  const response = await fetch(path, { cache });
  if (!response.ok) throw new Error(`${path}: ${response.status}`);
  return response.json();
}

// ---- Hiển thị tin ----
function loadRead() {
  try { return new Set(JSON.parse(localStorage.getItem(READ_KEY)) ?? []); } catch { return new Set(); }
}
const read = loadRead();
function markRead(url, element) {
  read.add(url);
  element?.classList.add('read');
  try { localStorage.setItem(READ_KEY, JSON.stringify([...read].slice(-READ_LIMIT))); } catch { /* bộ nhớ bị chặn thì bỏ qua */ }
}

// Nội dung từ nguồn ngoài luôn đi qua textContent, không dùng innerHTML.
function el(tag, props = {}, ...children) {
  const node = Object.assign(document.createElement(tag), props);
  node.append(...children.filter(Boolean));
  return node;
}

// Các tin đã hiện trên trang, để mở bài là thấy ngay tiêu đề trong lúc chờ nội dung.
const known = new Map();

// Có API thì đọc bài ngay trong trang; bản tĩnh chỉ mở được link gốc.
function storyLink(item, ...children) {
  known.set(item.url, item);
  const link = el('a', { href: API ? `?${new URLSearchParams({ [URL_NAMES.article]: item.url })}` : item.url, rel: 'noreferrer' }, ...children);
  if (read.has(item.url)) link.classList.add('read');
  link.addEventListener('click', event => {
    markRead(item.url, link);
    if (!API) return rememberPlace();
    if (event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return; // mở ở tab khác
    event.preventDefault();
    change({ ...DEFAULTS, article: item.url });
  });
  link.addEventListener('auxclick', event => event.button === 1 && markRead(item.url, link));
  return link;
}

function when(item) {
  const published = new Date(item.published);
  const today = isoDay.format(published) === daysAgo(0);
  return item.code ? dayMonth.format(published) : today ? clock.format(published) : `${clock.format(published)} ${dayMonth.format(published)}`;
}

// Ảnh hỏng thì bỏ đi, thẻ tin tự chuyển sang dạng chỉ có chữ.
function picture(item, eager) {
  const image = el('img', { src: item.image, alt: '', loading: eager ? 'eager' : 'lazy' });
  image.addEventListener('error', () => {
    image.closest('.story')?.classList.add('plain');
    image.remove();
  });
  return image;
}

function story(item, { look = '', summary = false, eager = false } = {}) {
  const link = storyLink(item, item.image && picture(item, eager), el('div', {},
    el('h3', { textContent: item.title }),
    summary && item.summary && el('p', { className: 'text', textContent: item.summary }),
    el('p', { className: 'meta' }, el('span', { textContent: item.source }), el('time', { textContent: when(item) }))));
  link.className += ` story ${look}`;
  link.classList.toggle('plain', !item.image);
  return link;
}

function documentList(items) {
  return el('ul', { className: 'documents' }, ...items.map(item => el('li', {}, storyLink(item,
    el('p', { className: 'code' }, el('b', { textContent: item.code }), el('time', { textContent: dayMonth.format(new Date(item.published)) })),
    el('p', { className: 'title', textContent: item.title })))));
}

function latestList(items) {
  const gold = el('div', { className: 'gold-box' });
  loadGold().then(prices => gold.replaceChildren(...goldBox(prices))).catch(console.error); // không có giá thì để trống
  return el('aside', { className: 'latest' }, gold, el('h2', { textContent: 'Vừa cập nhật' }),
    el('ul', {}, ...items.map(item => el('li', {}, storyLink(item, el('time', { textContent: when(item) }), el('p', { className: 'title', textContent: item.title }))))));
}

function section(topic, body) {
  return el('section', { className: 'topic' },
    el('div', { className: 'section-head' },
      el('h2', {}, el('button', { type: 'button', textContent: topic, onclick: () => change({ topic }) })),
      el('button', { type: 'button', className: 'more', textContent: 'Xem tất cả', ariaLabel: `Xem tất cả ${topic}`, onclick: () => change({ topic }) })),
    body);
}

function topicGrid(items) {
  // Tin có ảnh đứng trước để ô lớn không bị trống.
  const shown = items.toSorted((a, b) => Boolean(b.image) - Boolean(a.image)).slice(0, PER_SECTION);
  if (shown.length <= 2) return el('div', { className: 'pair' }, ...shown.map(item => story(item, { look: 'side', summary: true })));
  if (shown.length < PER_SECTION) return el('div', { className: 'even' }, ...shown.map(item => story(item, { summary: true })));
  const [first, ...rest] = shown;
  return el('div', { className: 'topic-grid' }, story(first, { look: 'feature', summary: true }), ...rest.map(item => story(item)));
}

function renderFront(items) {
  const news = items.filter(item => item.type === Kind.News);
  // Ba tin đầu lấy tin mới nhất của ba nguồn khác nhau, để một nguồn đăng dồn dập không chiếm hết.
  const top = index.sources.map(source => news.find(item => item.source === source && item.image && HEADLINES.includes(item.topic))).filter(Boolean)
    .sort((a, b) => b.published.localeCompare(a.published)).slice(0, 3);
  const [lead, ...second] = top;
  const latest = news.filter(item => !top.includes(item)).slice(0, LATEST_ON_FRONT);
  const parts = [lead && el('div', { className: 'hero' }, story(lead, { look: 'lead', summary: true, eager: true }),
    el('div', { className: 'second' }, ...second.map(item => story(item, { eager: true }))), latestList(latest))];
  for (const topic of index.topics) {
    const rest = items.filter(item => item.topic === topic && !top.includes(item));
    if (!rest.length) continue;
    parts.push(section(topic, rest[0].type === Kind.Document ? documentList(rest.slice(0, DOCUMENTS_ON_FRONT)) : topicGrid(rest)));
  }
  return parts.filter(Boolean);
}

function renderCards(items) {
  const news = items.filter(item => item.type === Kind.News);
  const documents = items.filter(item => item.type === Kind.Document);
  return [news.length && el('div', { className: 'grid' }, ...news.map(item => story(item, { summary: true }))),
    documents.length && documentList(documents),
    el('button', { type: 'button', className: 'action', textContent: 'Xem tin các ngày trước', onclick: () => change({ period: Period.Custom, from: daysAgo(OLDER_DAYS - 1), to: daysAgo(0) }) })].filter(Boolean);
}

// Tin trong kho lưu trữ chưa có ảnh. Cuộn tới đâu thì nhờ máy chủ lấy ảnh tới đó, mỗi lúc vài tin.
const waiting = [];
let loadingPreviews = 0;
function loadPreviews() {
  while (loadingPreviews < PARALLEL_PREVIEWS && waiting.length) {
    const { item, show, node } = waiting.shift();
    if (!node.isConnected) continue; // đã sang trang khác
    loadingPreviews++;
    getJson(`${API}/preview?${new URLSearchParams({ url: item.url })}`)
      .then(found => show(Object.assign(item, found))).catch(console.error)
      .finally(() => { loadingPreviews--; loadPreviews(); });
  }
}
const previews = new WeakMap();
const nearby = new IntersectionObserver(entries => {
  for (const { isIntersecting, target } of entries) {
    if (!isIntersecting) continue;
    nearby.unobserve(target);
    waiting.push({ node: target, ...previews.get(target) });
  }
  loadPreviews();
}, { rootMargin: '300px' });

// Khung ảnh giữ sẵn chỗ và ghi tên nguồn, nên thẻ không nhảy khi ảnh tới hoặc khi tin không có ảnh.
function resultCard(item, byDay) {
  const frame = el('div', { className: 'frame' }, el('span', { textContent: item.source }));
  const summary = el('p', { className: 'text' });
  const show = ({ image, summary: text }) => {
    summary.textContent = text ?? '';
    if (!image) return;
    const picture = el('img', { src: image, alt: '', loading: 'lazy' });
    picture.addEventListener('error', () => picture.remove());
    frame.append(picture);
  };
  const published = new Date(item.published);
  const link = storyLink(item, frame, el('div', {}, el('h3', { textContent: item.title }), summary,
    el('p', { className: 'meta' }, el('span', { textContent: item.topic }), el('time', { textContent: byDay ? clock.format(published) : fullDate.format(published) }))));
  link.classList.add('story', 'result');
  show(item);
  if (!item.image && API) {
    previews.set(link, { item, show });
    nearby.observe(link);
  }
  return link;
}

function resultDocument(item) {
  const link = storyLink(item, el('p', { className: 'code' }, el('b', { textContent: item.code }), el('time', { textContent: fullDate.format(new Date(item.published)) })),
    el('p', { className: 'title', textContent: item.title }));
  link.classList.add('result');
  return el('li', {}, link);
}

// Nhiều tin mỗi ngày thì chia theo ngày; tin thưa (tìm từ khoá trong nhiều năm) thì xếp liền một mạch.
function appendResults(container, items, byDay) {
  for (const item of items) {
    const day = byDay ? item.published.slice(0, 10) : 'all';
    if (container.lastElementChild?.dataset.day !== day) {
      const group = el('section', { className: byDay ? 'day' : '' }, byDay && el('h2', { textContent: longDate.format(noon(day)) }));
      group.dataset.day = day;
      container.append(group);
    }
    const group = container.lastElementChild;
    const look = item.code ? 'documents' : 'grid';
    if (group.lastElementChild?.className !== look) group.append(el(item.code ? 'ul' : 'div', { className: look }));
    group.lastElementChild.append(item.code ? resultDocument(item) : resultCard(item, byDay));
  }
}

// ---- Giá vàng ----
let goldRequest = null;
function loadGold() {
  goldRequest ??= getJson(API ? `${API}/gold` : 'data/gold.json').catch(error => { goldRequest = null; throw error; });
  return goldRequest;
}
const millions = value => (value / 1e6).toLocaleString('vi-VN', { minimumFractionDigits: 1, maximumFractionDigits: 2 });
const shortTime = value => { const date = new Date(value); return `${clock.format(date)} ${dayMonth.format(date)}`; };

// So với ngày có giá gần nhất trước đó.
function goldChange(history, field, at = history.length - 1) {
  const change = at > 0 ? history[at][field] - history[at - 1][field] : 0;
  return change ? el('span', { className: change > 0 ? 'up' : 'down', textContent: `${change > 0 ? '▲' : '▼'} ${millions(Math.abs(change))}` }) : null;
}

function goldBox({ shops, history }) {
  const shop = shops.find(({ name }) => name === HISTORY_SHOP);
  if (!shop) return [];
  const [bar] = shop.rows;
  const figure = (label, field) => el('div', {}, el('dt', { textContent: label }), el('dd', { textContent: millions(bar[field]) }, goldChange(history, field)));
  return [el('div', { className: 'gold-head' }, el('h2', { textContent: 'Vàng miếng SJC' }),
    el('button', { type: 'button', className: 'more', textContent: 'Bảng giá', onclick: () => change({ ...DEFAULTS, view: View.Gold }) })),
  el('dl', {}, figure('Mua vào', 'buy'), figure('Bán ra', 'sell')),
  el('p', { className: 'meta', textContent: `Triệu đồng/lượng, ${shop.name} niêm yết ${shortTime(shop.updated)}` })];
}

const cells = (tag, values) => el('tr', {}, ...values.map(value => value instanceof Node ? el(tag, {}, value) : el(tag, { textContent: value })));

function goldShop({ name, url, updated, rows }) {
  return el('section', { className: 'gold-shop' },
    el('div', { className: 'section-head' }, el('h2', { textContent: name }), el('p', { className: 'meta', textContent: updated ? `Cập nhật ${shortTime(updated)}` : '' })),
    el('table', {}, el('thead', {}, cells('th', ['Loại vàng', 'Mua vào', 'Bán ra'])),
      el('tbody', {}, ...rows.map(row => cells('td', [row.name, millions(row.buy), millions(row.sell)])))),
    el('p', { className: 'meta' }, sourceLink({ url }, `Xem tại ${name}`)));
}

function goldHistory(history) {
  const rows = history.map((day, at) => cells('td', [fullDate.format(noon(day.date)),
    el('span', {}, `${millions(day.buy)} `, goldChange(history, 'buy', at) ?? ''), el('span', {}, `${millions(day.sell)} `, goldChange(history, 'sell', at) ?? '')]));
  return el('section', { className: 'gold-shop' }, el('div', { className: 'section-head' }, el('h2', { textContent: `Vàng miếng SJC tại ${HISTORY_SHOP} theo ngày` })),
    el('table', {}, el('thead', {}, cells('th', ['Ngày', 'Mua vào', 'Bán ra'])), el('tbody', {}, ...rows.slice(-HISTORY_DAYS).reverse())));
}

async function showGold(isCurrent) {
  document.title = 'Giá vàng hôm nay | Đọc báo sáng';
  $('content').replaceChildren(el('p', { className: 'loading', textContent: 'Đang tải giá vàng…' }));
  goldRequest = null; // mở trang này thì luôn hỏi giá mới
  const prices = await loadGold();
  if (!isCurrent()) return;
  if (!prices.shops.length) throw new Error('Chưa có giá vàng');
  const page = el('div', { className: 'gold' }, el('h1', { textContent: 'Giá vàng hôm nay' }),
    el('p', { className: 'text', textContent: 'Đơn vị: triệu đồng/lượng. Giá do từng thương hiệu công bố, chỉ để tham khảo.' }),
    el('div', { className: 'gold-shops' }, ...prices.shops.map(goldShop), prices.history.length > 1 && goldHistory(prices.history)));
  $('content').replaceChildren(page);
  if (!API) return;
  getJson(`${API}/articles?${new URLSearchParams({ q: 'giá vàng', limit: GOLD_NEWS })}`).then(({ items }) => {
    if (isCurrent() && items.length) page.append(el('section', { className: 'results' },
      el('div', { className: 'section-head' }, el('h2', { textContent: 'Tin giá vàng' }),
        el('button', { type: 'button', className: 'more', textContent: 'Xem tất cả', onclick: () => change({ ...DEFAULTS, query: 'giá vàng' }) })),
      el('div', { className: 'grid' }, ...items.map(item => resultCard(item, false)))));
  }).catch(console.error);
}

// ---- Trang đọc bài ----
const sourceLink = (item, text, className = '') => el('a', { href: item.url, target: '_blank', rel: 'noopener noreferrer', className, textContent: text });

function tableBlock({ rows }) {
  return el('div', { className: 'table' }, el('table', {}, ...rows.map(row => el('tr', {}, ...row.map(cell =>
    el('td', { textContent: cell.text, colSpan: cell.colspan ?? 1, rowSpan: cell.rowspan ?? 1 }))))));
}

function imageBlock({ url, caption }, eager) {
  const image = el('img', { src: url, alt: caption ?? '', loading: eager ? 'eager' : 'lazy' });
  const figure = el('figure', {}, image, caption && el('figcaption', { textContent: caption }));
  image.addEventListener('error', () => figure.remove());
  return figure;
}

function articleBody(blocks) {
  const nodes = [];
  for (const block of blocks) {
    if (block.type === Block.Item) {
      if (nodes.at(-1)?.tagName !== 'UL') nodes.push(el('ul'));
      nodes.at(-1).append(el('li', { textContent: block.text }));
    } else if (block.type === Block.Quote) {
      if (nodes.at(-1)?.tagName !== 'BLOCKQUOTE') nodes.push(el('blockquote'));
      nodes.at(-1).append(el('p', { textContent: block.text }));
    } else if (block.type === Block.Image) nodes.push(imageBlock(block, block === blocks[0]));
    else if (block.type === Block.Table) nodes.push(tableBlock(block));
    else if (block.type === Block.File) nodes.push(sourceLink(block, `Tải ${block.text}`, 'file'));
    else nodes.push(el(block.type === Block.Heading ? 'h2' : 'p', { textContent: block.text }));
  }
  return nodes;
}

function articlePage(item, body) {
  const opened = history.state?.inside;
  return el('article', { className: 'article' },
    el('button', { type: 'button', className: 'back', textContent: '← Quay lại', onclick: () => opened ? history.back() : change(DEFAULTS) }),
    el('button', { type: 'button', className: 'topic-name', textContent: item.topic, onclick: () => change({ ...DEFAULTS, topic: item.topic }) }),
    el('h1', { textContent: item.title }),
    el('p', { className: 'meta' }, el('span', { textContent: item.source }),
      el('time', { textContent: item.code ? fullDate.format(new Date(item.published)) : `${longDate.format(new Date(item.published))}, ${clock.format(new Date(item.published))}` }),
      sourceLink(item, 'Xem bản gốc')),
    ...body);
}

function articleContent(item) {
  const body = [];
  if (item.summary) body.push(el('p', { className: 'sapo', textContent: item.summary }));
  if (item.full) {
    body.push(el('div', { className: 'body' }, ...articleBody(item.blocks)));
    body.push(el('p', { className: 'credit' }, `Nguồn: ${item.credit}. `, sourceLink(item, 'Đọc bản gốc')));
    return body;
  }
  if (item.image) body.push(imageBlock({ url: item.image }, true));
  const reason = item.failed ? 'Trang nguồn đang không trả lời nên chưa lấy được nội dung bài.'
    : item.credit ? 'Bài này có định dạng riêng, không lấy được nội dung về đây.'
      : `Bài thuộc bản quyền của ${item.source}, nên ở đây chỉ có phần giới thiệu.`;
  body.push(el('div', { className: 'notice' }, el('p', { textContent: reason }),
    item.failed && el('button', { type: 'button', className: 'action', textContent: 'Thử lại', onclick: () => render() }),
    sourceLink(item, `Đọc toàn bài tại ${item.source}`, 'action')));
  return body;
}

async function showArticle(isCurrent) {
  const url = state.article;
  const draft = known.get(url);
  if (draft) {
    document.title = `${draft.title} | Đọc báo sáng`;
    $('content').replaceChildren(el('div', { className: 'reading' }, articlePage(draft, [
      draft.summary && el('p', { className: 'sapo', textContent: draft.summary }), el('p', { className: 'loading', textContent: 'Đang tải bài viết…' })])));
  } else $('content').replaceChildren(el('p', { className: 'loading', textContent: 'Đang tải bài viết…' }));
  const item = await getJson(`${API}/article?${new URLSearchParams({ url })}`);
  if (!isCurrent()) return;
  document.title = `${item.title} | Đọc báo sáng`;
  const page = el('div', { className: 'reading' }, articlePage(item, articleContent(item)));
  $('content').replaceChildren(page);
  markRead(url);
  // Tin cùng chuyên mục là phần thêm, lỗi thì bỏ qua.
  getJson(`${API}/articles?${new URLSearchParams({ topic: item.topic, limit: RELATED + 1 })}`).then(({ items }) => {
    const others = items.filter(other => other.url !== url).slice(0, RELATED);
    if (isCurrent() && others.length) page.append(el('aside', { className: 'related' }, el('h2', { textContent: 'Cùng chuyên mục' }), ...others.map(other => story(other, { look: 'small' }))));
  }).catch(console.error);
}

// ---- Lấy dữ liệu ----
const range = () => state.period === Period.Custom ? { from: state.from, to: state.to } : { from: '', to: '' };

function countGroups(rows) {
  const groups = new Map();
  for (const { source, topic } of rows) {
    const key = `${source}|${topic}`;
    if (!groups.has(key)) groups.set(key, { source, topic, total: 0 });
    groups.get(key).total++;
  }
  return [...groups.values()];
}
const chosen = row => (!state.source || row.source === state.source) && (!state.topic || row.topic === state.topic);

const monthCache = new Map();
function loadMonth(month) {
  if (!monthCache.has(month)) {
    const request = getJson(`data/archive/${month}.json`, 'default');
    request.catch(() => monthCache.delete(month)); // để lần sau thử tải lại
    monthCache.set(month, request);
  }
  return monthCache.get(month);
}

// Bản tĩnh: mỗi tháng một file, chỉ tải các tháng nằm trong khoảng đã chọn.
async function rowsFromFiles(isCurrent) {
  const { from, to } = range();
  const matches = matcher();
  const months = index.months.filter(month => month >= from.slice(0, 7) && (!to || month <= to.slice(0, 7)));
  const rows = [];
  for (let start = 0; start < months.length && isCurrent(); start += PARALLEL_MONTHS) {
    if (start) $('status').textContent = `Đang tìm ${start}/${months.length} tháng…`;
    for (const month of await Promise.all(months.slice(start, start + PARALLEL_MONTHS).map(loadMonth))) {
      for (const row of month) {
        const day = row.published.slice(0, 10);
        if (day >= from && (!to || day <= to) && matches(row)) rows.push(row);
      }
    }
  }
  return rows;
}

async function openResults(isCurrent) {
  if (API) {
    return offset => {
      const filters = { q: state.query, ...range(), source: state.source, topic: state.topic };
      const params = new URLSearchParams(Object.entries(filters).filter(([, value]) => value));
      return getJson(`${API}/articles?${params}&limit=${RESULTS_STEP}&offset=${offset}`);
    };
  }
  const rows = await rowsFromFiles(isCurrent);
  const found = rows.filter(chosen);
  return async offset => ({ total: found.length, groups: countGroups(rows), items: found.slice(offset, offset + RESULTS_STEP) });
}

async function loadEdition() {
  const date = index.dates[0];
  edition = await getJson(API ? `${API}/editions/${date}` : `data/${date}.json`);
  const failed = edition.sources.filter(source => !source.ok).map(source => `${source.name} (${source.topic})`);
  $('warning').hidden = !failed.length;
  $('warning').textContent = `Lần cập nhật gần nhất không lấy được tin từ: ${failed.join(', ')}.`;
  $('edition').textContent = `${longDate.format(noon(date))}, cập nhật lúc ${clock.format(new Date(edition.updated))}`;
}

// ---- Bộ lọc ----
const sum = groups => groups.reduce((total, group) => total + group.total, 0);

function option(key, label, active, onclick) {
  const button = el('button', { type: 'button', ariaPressed: String(active), onclick, textContent: label });
  button.dataset.key = key;
  return button;
}

function fill(id, buttons) {
  const focused = $(id).contains(document.activeElement) && document.activeElement.dataset.key;
  $(id).replaceChildren(...buttons);
  if (focused !== false) buttons.find(button => button.dataset.key === focused)?.focus({ preventScroll: true });
}

// ---- Ô chọn ngày: bấm một ngày để xem ngày đó, bấm thêm ngày thứ hai để lấy cả khoảng ----
const calendar = { month: '', start: '' }; // start là ngày đầu đã bấm, đang chờ ngày thứ hai
const lastDay = month => new Date(Date.UTC(+month.slice(0, 4), +month.slice(5), 0)).getUTCDate();
const addDays = (day, days) => new Date(Date.parse(`${day}T00:00:00Z`) + days * 86400000).toISOString().slice(0, 10);
const addMonths = (month, months) => new Date(Date.UTC(+month.slice(0, 4), +month.slice(5) - 1 + months, 1)).toISOString().slice(0, 7);
const firstDate = () => `${index.months.at(-1)}-01`;

function showMonth(month) {
  const [first, last] = [firstDate().slice(0, 7), daysAgo(0).slice(0, 7)];
  calendar.month = month < first ? first : month > last ? last : month;
  renderCalendar();
}

function pickDay(day) {
  const { start } = calendar;
  const [from, to] = start && start > day ? [day, start] : [start || day, day];
  calendar.start = start ? '' : day;
  // Ngày thứ hai chỉ mở rộng lần chọn đầu, nên không thêm một bước Quay lại.
  change({ period: Period.Custom, from, to }, { push: !start });
  if (start) closeCalendar();
  else focusDay(day);
}

function focusDay(day) {
  if (day < firstDate() || day > daysAgo(0)) return;
  if (day.slice(0, 7) !== calendar.month) showMonth(day.slice(0, 7));
  $('calendar').querySelector(`[data-day="${day}"]`)?.focus({ preventScroll: true });
}

function renderCalendar() {
  if ($('calendar').hidden) return;
  const { month } = calendar;
  const [today, first] = [daysAgo(0), firstDate()];
  const step = (label, text, months) => el('button', { type: 'button', className: 'step', ariaLabel: label, textContent: text, onclick: () => showMonth(addMonths(month, months)),
    disabled: addMonths(month, months) < first.slice(0, 7) || addMonths(month, months) > today.slice(0, 7) });
  const select = (label, options, value, onchange) => el('select', { ariaLabel: label, onchange: event => onchange(event.target.value) },
    ...options.map(([key, text]) => new Option(text, key, false, key === value)));
  const years = [...new Set(index.months.map(value => value.slice(0, 4)).concat(today.slice(0, 4)))].sort().reverse();
  const months = Array.from({ length: 12 }, (_, i) => String(i + 1).padStart(2, '0'));
  const custom = state.period === Period.Custom;
  const days = Array.from({ length: lastDay(month) }, (_, i) => {
    const day = `${month}-${String(i + 1).padStart(2, '0')}`;
    const button = el('button', { type: 'button', textContent: i + 1, ariaLabel: longDate.format(noon(day)), disabled: day < first || day > today, onclick: () => pickDay(day) });
    button.dataset.day = day;
    const inside = custom && day >= state.from && day <= state.to;
    button.ariaPressed = String(inside);
    button.classList.toggle('edge', inside && (day === state.from || day === state.to));
    button.classList.toggle('today', day === today);
    return button;
  });
  const blanks = (new Date(`${month}-01T00:00:00Z`).getUTCDay() + 6) % 7; // tuần bắt đầu từ thứ Hai
  $('calendar').replaceChildren(
    el('div', { className: 'months' }, step('Tháng trước', '‹', -1),
      select('Tháng', months.map(value => [value, `Tháng ${+value}`]), month.slice(5), value => showMonth(`${month.slice(0, 4)}-${value}`)),
      select('Năm', years.map(value => [value, value]), month.slice(0, 4), value => showMonth(`${value}-${month.slice(5)}`)),
      step('Tháng sau', '›', 1)),
    el('div', { className: 'days' }, ...['T2', 'T3', 'T4', 'T5', 'T6', 'T7', 'CN'].map(name => el('span', { textContent: name })),
      ...Array.from({ length: blanks }, () => el('i')), ...days),
    el('p', { className: 'hint', textContent: calendar.start ? `Đang xem ${fullDate.format(noon(calendar.start))}. Bấm thêm một ngày để lấy cả khoảng.` : 'Bấm một ngày, hoặc hai ngày để lấy cả khoảng.' }),
    el('div', { className: 'shortcuts' }, ...[[Period.Latest, 'Tin mới nhất'], [Period.All, 'Cả 5 năm']].map(([period, label]) =>
      option(period, label, state.period === period, () => { change({ period }); closeCalendar(); }))));
}

function openCalendar() {
  calendar.start = '';
  $('calendar').hidden = false;
  $('date').ariaExpanded = 'true';
  showMonth((state.period === Period.Custom ? state.to : daysAgo(0)).slice(0, 7));
}
function closeCalendar({ focus = true } = {}) {
  if ($('calendar').hidden) return;
  $('calendar').hidden = true;
  $('date').ariaExpanded = 'false';
  if (focus) $('date').focus({ preventScroll: true });
}

function renderPeriod() {
  $('date-label').textContent = periodLabel();
  $('date-clear').hidden = state.period === Period.Latest;
  renderCalendar();
}

// Số tin cạnh mỗi nguồn là số kết quả sẽ thấy khi chọn; nguồn không có tin thì không hiện.
let groups = [];
function renderFacets() {
  const counted = index.sources.map(name => [name, sum(groups.filter(group => group.source === name && (!state.topic || group.topic === state.topic)))]);
  $('sources').replaceChildren(new Option('Tất cả', '', false, !state.source), ...counted.filter(([name, count]) => count || name === state.source)
    .map(([name, count]) => new Option(`${name} (${number(count)})`, name, false, name === state.source)));
  const inList = !state.article && !state.view;
  const buttons = () => [option('', 'Trang chủ', inList && !state.topic, () => change(DEFAULTS)),
    option(View.Gold, 'Giá vàng', !state.article && state.view === View.Gold, () => change({ ...DEFAULTS, view: View.Gold })),
    ...index.topics.map(name => option(name, name, inList && name === state.topic, () => change({ topic: name })))];
  fill('topics', buttons());
  fill('all-topics', buttons());
  // Trên thanh cuộn ngang, kéo mục đang xem vào tầm nhìn.
  const strip = $('topics');
  const active = strip.querySelector('[aria-pressed="true"]');
  if (active) strip.scrollLeft = Math.max(0, active.offsetLeft - strip.offsetLeft - (strip.clientWidth - active.offsetWidth) / 2);
}

function periodLabel() {
  if (state.period === Period.Latest) return 'Tin mới nhất';
  if (state.period === Period.All) return 'Cả 5 năm';
  const [from, to] = [state.from, state.to].map(day => fullDate.format(noon(day)));
  return from === to ? from : `${from} – ${to}`;
}

// Ngày, nguồn và chuyên mục đã hiện ở ô chọn của chúng, nên ở đây chỉ nhắc từ khoá.
function renderActive() {
  $('active').replaceChildren(state.query ? el('button', { type: 'button', className: 'chip', title: 'Bỏ từ khoá', onclick: () => change({ query: '' }) },
    `“${state.query}”`, el('span', { textContent: '×', ariaLabel: 'Bỏ từ khoá' })) : '');
}

$('sources').onchange = event => chooseSource(event.target.value);
function chooseSource(source) {
  const hasTopic = groups.some(group => (!source || group.source === source) && group.topic === state.topic);
  change({ source, topic: hasTopic ? state.topic : '' });
}

function change(patch, { push = true } = {}) {
  Object.assign(state, { article: '', view: View.List }, patch);
  // Tìm từ khoá là tìm trong toàn bộ dữ liệu, không chỉ trong số báo mới nhất.
  if (patch.query && state.period === Period.Latest) state.period = Period.All;
  if (!('query' in patch) || push) $('search').value = state.query;
  saveToUrl(push);
  render();
  if (push) window.scrollTo({ top: 0 });
}

// ---- Dựng trang ----
let currentRun = 0;
async function render(shown = 0) {
  const run = ++currentRun;
  const isCurrent = () => run === currentRun;
  renderPeriod();
  renderActive();
  renderFacets();
  $('content').ariaBusy = String(!state.article && !state.view);
  $('filters').hidden = Boolean(state.article || state.view);
  document.title = 'Đọc báo sáng';
  try {
    if (state.article) await showArticle(isCurrent);
    else if (state.view === View.Gold) await showGold(isCurrent);
    else if (state.period === Period.Latest) {
      if (!edition) await loadEdition();
      if (isCurrent()) showEdition();
    } else {
      $('status').textContent = 'Đang tìm…';
      await showResults(isCurrent, shown);
    }
  } catch (error) {
    console.error(error);
    if (!isCurrent()) return;
    $('status').textContent = '';
    $('content').replaceChildren(el('div', { className: 'empty' }, el('p', { textContent: 'Không tải được tin. Hãy kiểm tra mạng rồi thử lại.' }),
      el('button', { type: 'button', className: 'action', textContent: 'Thử lại', onclick: () => render(shown) })));
  }
  if (isCurrent()) $('content').ariaBusy = 'false';
}

function showCount(total) {
  $('status').textContent = `${number(total)} tin`;
}

function showEdition() {
  const items = edition.items.filter(chosen);
  groups = countGroups(edition.items);
  renderFacets();
  showCount(items.length);
  $('content').replaceChildren(...(!items.length ? [emptyMessage()] : state.source || state.topic ? renderCards(items) : renderFront(items)));
}

function emptyMessage() {
  return el('div', { className: 'empty' }, el('p', { textContent: 'Không có tin nào khớp với bộ lọc.' }),
    state.period !== Period.All && el('button', { type: 'button', className: 'action', textContent: 'Tìm trong cả 5 năm', onclick: () => change({ period: Period.All }) }));
}

async function showResults(isCurrent, shown) {
  const load = await openResults(isCurrent);
  if (!isCurrent()) return;
  const first = await load(0);
  if (!isCurrent()) return;
  groups = first.groups;
  renderFacets();
  showCount(first.total);
  if (!first.total) return $('content').replaceChildren(emptyMessage());

  const list = el('div', { className: 'results' });
  const byDay = first.items.length / new Set(first.items.map(item => item.published.slice(0, 10))).size >= DENSE_DAY;
  const more = el('button', { type: 'button', className: 'action', textContent: 'Xem thêm', onclick: async () => {
    more.disabled = true;
    try { await next(); } catch (error) { console.error(error); more.textContent = 'Lỗi mạng, bấm để thử lại'; }
    more.disabled = false;
  } });
  let count = 0;
  const add = items => {
    appendResults(list, items, byDay);
    count += items.length;
    more.hidden = count >= first.total || !items.length;
    more.textContent = 'Xem thêm';
  };
  async function next() {
    const { items } = await load(count);
    if (isCurrent()) add(items);
  }
  add(first.items);
  while (isCurrent() && !more.hidden && count < shown) await next();
  if (isCurrent()) $('content').replaceChildren(list, more);
}

// ---- Địa chỉ trang: tải lại, gửi link hay bấm Quay lại đều giữ nguyên bộ lọc ----
const URL_NAMES = { period: 'ky', from: 'from', to: 'to', source: 'source', topic: 'topic', query: 'q', article: 'bai', view: 'xem' };
function rememberPlace() {
  history.replaceState({ ...history.state, y: window.scrollY, shown: document.querySelectorAll('.result').length }, '');
}
function saveToUrl(push) {
  const params = new URLSearchParams();
  for (const [name, key] of Object.entries(URL_NAMES)) {
    if (['from', 'to'].includes(name) && state.period !== Period.Custom) continue;
    if (state[name] !== DEFAULTS[name]) params.set(key, state[name]);
  }
  const url = params.size ? `?${params}` : location.pathname;
  if (new URL(url, location.href).href === location.href) return;
  if (push) rememberPlace();
  history[push ? 'pushState' : 'replaceState'](push ? { inside: true } : history.state, '', url);
}
function loadFromUrl() {
  const params = new URLSearchParams(location.search);
  Object.assign(state, DEFAULTS);
  for (const [name, key] of Object.entries(URL_NAMES)) state[name] = params.get(key) ?? DEFAULTS[name];
  const isDay = day => /^\d{4}-\d{2}-\d{2}$/.test(day) && !Number.isNaN(noon(day).getTime());
  if (!Object.values(Period).includes(state.period)) state.period = state.query ? Period.All : Period.Latest;
  if (!isDay(state.from) || !isDay(state.to)) {
    state.from = state.to = '';
    if (state.period === Period.Custom) state.period = Period.Latest;
  }
  if (!API) state.article = '';
  if (!Object.values(View).includes(state.view)) state.view = View.List;
  if (!index.sources.includes(state.source)) state.source = '';
  if (!index.topics.includes(state.topic)) state.topic = '';
  $('search').value = state.query;
}
async function restore() {
  const place = history.state;
  loadFromUrl();
  await render(place?.shown ?? 0);
  if (place?.y) {
    // Phông chữ tải xong làm chữ xuống dòng khác đi, nên phải chờ rồi mới cuộn cho đúng chỗ.
    document.body.getBoundingClientRect();
    await Promise.race([document.fonts.ready, new Promise(resolve => setTimeout(resolve, 1500))]);
  }
  window.scrollTo({ top: place?.y ?? 0 });
}

let typing;
$('search').oninput = event => {
  clearTimeout(typing);
  typing = setTimeout(() => {
    const query = event.target.value.trim();
    if (query !== state.query) change({ query, ...(!query && state.period === Period.All ? { period: Period.Latest } : {}) }, { push: false });
  }, 300);
};
$('filters').onsubmit = event => event.preventDefault();
$('date-clear').onclick = () => { change({ period: Period.Latest }); closeCalendar(); };
$('date').onclick = () => $('calendar').hidden ? openCalendar() : closeCalendar();
document.addEventListener('pointerdown', event => event.target.closest('.date') || closeCalendar({ focus: false }));
$('calendar').parentElement.addEventListener('keydown', event => {
  if (event.key === 'Escape') return closeCalendar();
  const move = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -7, ArrowDown: 7 }[event.key];
  if (!move || !event.target.dataset.day) return;
  event.preventDefault();
  focusDay(addDays(event.target.dataset.day, move));
});

// ---- Sáng, tối: theme.js đã áp dụng lựa chọn cũ trước khi trang hiện; chưa chọn thì theo máy ----
const dark = matchMedia('(prefers-color-scheme: dark)');
const currentTheme = () => document.documentElement.dataset.theme ?? (dark.matches ? Theme.Dark : Theme.Light);
function renderTheme() {
  const label = currentTheme() === Theme.Dark ? 'Chuyển sang nền sáng' : 'Chuyển sang nền tối';
  Object.assign($('theme'), { title: label, ariaLabel: label });
  $('theme').dataset.now = currentTheme();
}
$('theme').onclick = () => {
  const theme = currentTheme() === Theme.Dark ? Theme.Light : Theme.Dark;
  document.documentElement.dataset.theme = theme;
  try { localStorage.setItem('theme', theme); } catch { /* bộ nhớ bị chặn thì chỉ đổi cho lần này */ }
  renderTheme();
};
dark.addEventListener('change', renderTheme);
renderTheme();
// ---- Bảng tất cả chuyên mục ----
function toggleMenu(open) {
  $('all-topics').hidden = !open;
  $('menu').ariaExpanded = String(open);
}
$('menu').onclick = () => toggleMenu($('all-topics').hidden);
$('all-topics').addEventListener('click', () => toggleMenu(false));
document.addEventListener('pointerdown', event => event.target.closest('nav') || toggleMenu(false));
document.querySelector('nav').addEventListener('keydown', event => {
  if (event.key !== 'Escape' || $('all-topics').hidden) return;
  toggleMenu(false);
  $('menu').focus();
});
$('home').onclick = event => {
  if (event.ctrlKey || event.metaKey || event.shiftKey) return;
  event.preventDefault();
  change(DEFAULTS);
};
window.addEventListener('popstate', restore);
window.addEventListener('pagehide', rememberPlace);

try {
  history.scrollRestoration = 'manual';
  Object.assign(index, await getJson(API ? `${API}/index` : 'data/index.json'));
  loadEdition().catch(console.error); // để có ngày cập nhật ở đầu trang dù đang xem mục nào
  await restore();
} catch (error) {
  console.error(error);
  $('edition').textContent = 'Không tải được dữ liệu. Hãy kiểm tra mạng rồi tải lại trang.';
}
