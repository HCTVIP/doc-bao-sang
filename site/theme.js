// Chạy trước khi trang hiện, để không nháy sai màu lúc tải.
try {
  const theme = localStorage.getItem('theme');
  if (theme === 'light' || theme === 'dark') document.documentElement.dataset.theme = theme;
} catch { /* bộ nhớ bị chặn thì theo máy */ }
