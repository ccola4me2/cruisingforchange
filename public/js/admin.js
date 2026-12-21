// Board admin page. All data comes from /api/* (src/admin.js); this file only draws it.
(function () {
  const $ = (id) => document.getElementById(id);
  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
  const usd = (c) => (c < 0 ? '-' : '') + '$' + (Math.abs(c || 0) / 100).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const day = (ms) => (ms ? new Date(ms).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' }) : '');
  const ymd = (s) => (s ? new Date(s + 'T12:00:00').toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' }) : '');
  const size = (b) => (b > 1048576 ? (b / 1048576).toFixed(1) + ' MB' : Math.max(1, Math.round(b / 1024)) + ' KB');
  const pill = (status, test) => `<span class="pill ${esc(status)}">${esc(status)}</span>${test ? ' <span class="pill test">test</span>' : ''}`;

  let meta = { categories: [], paid_how: [], folders: [] };
  let expenses = [];
  let docs = [];

  async function api(path, opts) {
    const r = await fetch(path, opts);
    if (r.status === 401) {
      location.replace('/admin/login');
      throw new Error('signed out');
    }
    const d = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(d.error || 'Something went wrong.');
    return d;
  }
  const q = () => `year=${$('year').value}${$('withTest').checked ? '&test=1' : ''}`;

  // ---------- tabs ----------
  const loaders = { overview: loadOverview, gifts: loadGifts, sales: loadSales, expenses: loadExpenses, documents: loadDocs };
  function show() {
    const tab = (location.hash || '#overview').slice(1);
    const name = loaders[tab] ? tab : 'overview';
    document.querySelectorAll('[data-pane]').forEach((s) => (s.hidden = s.dataset.pane !== name));
    document.querySelectorAll('[data-tab]').forEach((a) => a.classList.toggle('on', a.dataset.tab === name));
    $('yearRow').hidden = name === 'documents';
    loaders[name]().catch((e) => console.error(e));
  }

  // ---------- overview ----------
  async function loadOverview() {
    const s = await api('/api/summary?' + q());
    const card = (label, cents, sub) => `<div class="card"><div class="hint">${label}</div><div class="big ${cents < 0 ? 'neg' : ''}">${usd(cents)}</div><div class="hint">${sub || ''}</div></div>`;
    $('ovCards').innerHTML =
      card('Gifts received', s.gifts.net_cents, `${s.gifts.count} gift${s.gifts.count === 1 ? '' : 's'}: ${usd(s.gifts.online_cents)} online${s.gifts.inkind_cents ? `, ${usd(s.gifts.inkind_cents)} in goods or services` : ''}${s.gifts.refunded_cents ? `, ${usd(s.gifts.refunded_cents)} refunded` : ''}`) +
      card('Costs paid by board members as gifts', s.board_gifts.cents, `${s.board_gifts.count} expense${s.board_gifts.count === 1 ? '' : 's'}`) +
      card('Shop sales (before tax)', s.sales.net_cents, `${s.sales.count} paid order${s.sales.count === 1 ? '' : 's'}, ${usd(s.sales.tax_cents)} sales tax held for the state`) +
      card('Expenses', s.expenses.cents, `${s.expenses.count} entered`) +
      card('Net for the year', s.net_cents, 'Gifts + board-paid costs + sales - expenses');
    const cats = Object.entries(s.expenses.by_category).sort((a, b) => b[1] - a[1]);
    $('ovCats').innerHTML = cats.length
      ? `<table><tbody>${cats.map(([c, v]) => `<tr><td>${esc(c)}</td><td class="num">${usd(v)}</td></tr>`).join('')}</tbody><tfoot><tr><td>Total</td><td class="num">${usd(s.expenses.cents)}</td></tr></tfoot></table>`
      : '<p class="hint">No expenses entered for this year yet.</p>';
    const notes = [];
    if (s.sales.reserved_count) notes.push(`${s.sales.reserved_count} shop pre-order${s.sales.reserved_count === 1 ? ' is' : 's are'} reserved and not paid yet (${usd(s.sales.reserved_cents)} before tax). They count as sales once paid.`);
    if (s.expenses.owed_cents) notes.push(`${usd(s.expenses.owed_cents)} of expenses were paid by board members who are waiting to be paid back.`);
    if (s.sales.tax_cents) notes.push(`${usd(s.sales.tax_cents)} in sales tax was collected. It belongs to the state and is paid with the sales tax return.`);
    notes.push('Florida registration CH150149 renews by December 15 each year. The Sunbiz annual report is due by May 1 and the IRS 990-N by May 15.');
    $('ovNotes').innerHTML = notes.map((n) => `<p style="margin:0 0 0.6rem;">${esc(n)}</p>`).join('');
  }

  // ---------- gifts ----------
  let giftList = [];
  async function loadGifts() {
    $('giftsCsv').href = '/api/gifts?format=csv&' + q();
    ({ gifts: giftList } = await api('/api/gifts?' + q()));
    $('giftsBody').innerHTML = giftList.length
      ? giftList.map((g) => {
          const how = `${esc(g.method)}${g.reference ? `<div class="hint">${esc(g.reference)}</div>` : ''}${g.inkind_desc ? `<div class="hint">${esc(g.inkind_desc)}</div>` : ''}`;
          const who = `${esc(g.name || 'Anonymous')}<div class="hint">${esc([g.email, g.phone].filter(Boolean).join(' · '))}</div>${g.purpose ? `<div class="hint">For: ${esc(g.purpose)}</div>` : ''}${g.note ? `<div class="hint">${esc(g.note)}</div>` : ''}`;
          const ack = g.source === 'stripe' ? '<span class="hint">Emailed</span>' : g.acknowledged_on ? ymd(g.acknowledged_on) : g.net_cents >= 25000 ? '<span class="pill reserved">Needed</span>' : '<span class="hint">Not yet</span>';
          const tools = g.source === 'stripe'
            ? `${pill(g.status, g.test)}`
            : `${g.file_name ? `<a href="/api/file?kind=gift&view=1&id=${encodeURIComponent(g.id)}" target="_blank" rel="noopener">Copy</a> &nbsp; ` : ''}<button class="link" data-giftedit="${esc(g.id)}">Edit</button> &nbsp; <button class="link" data-giftdel="${esc(g.id)}" style="color:var(--red);">Delete</button>`;
          return `<tr><td>${ymd(g.received_on)}</td><td>${who}</td><td>${how}</td><td class="num">${usd(g.received_cents)}</td>
            <td class="num">${g.refunded_cents ? usd(g.refunded_cents) : ''}</td><td class="num">${usd(g.net_cents)}</td><td>${ack}</td><td style="white-space:nowrap;">${tools}</td></tr>`;
        }).join('')
      : `<tr><td colspan="8" class="empty">No gifts for this year yet. Use "Add a gift" to enter a check, cash or donated item.</td></tr>`;
    const net = giftList.reduce((t, g) => t + g.net_cents, 0);
    $('giftsFoot').innerHTML = giftList.length ? `<tr><td colspan="5">Total</td><td class="num">${usd(net)}</td><td colspan="2"></td></tr>` : '';
  }
  function syncMethod() {
    const f = $('giftForm');
    const inkind = f.method.value === meta.gift_methods[5];
    $('inkindWrap').hidden = !inkind;
    $('refWrap').hidden = inkind || f.method.value === 'Cash';
    $('amountLabel').textContent = inkind ? 'Fair value ($)' : 'Amount ($)';
  }
  function openGift(g) {
    const f = $('giftForm');
    f.reset();
    $('giftMsg').textContent = '';
    $('giftFormTitle').textContent = g ? 'Edit gift' : 'Add a gift';
    f.id.value = g ? g.id : '';
    f.received_on.value = g ? g.received_on : new Date().toISOString().slice(0, 10);
    f.donor_name.value = g ? g.name || '' : '';
    f.method.value = g ? g.method : meta.gift_methods[0];
    f.amount.value = g ? (g.amount_cents / 100).toFixed(2) : '';
    for (const k of ['reference', 'inkind_desc', 'purpose', 'acknowledged_on', 'note']) f[k].value = g ? g[k] || '' : '';
    f.donor_email.value = g ? g.email || '' : '';
    f.donor_phone.value = g ? g.phone || '' : '';
    f.donor_address.value = g ? g.address || '' : '';
    $('giftFileNow').textContent = g && g.file_name ? `On file: ${g.file_name}. Choose a file only to replace it.` : '';
    syncMethod();
    $('giftFormCard').hidden = false;
    f.donor_name.focus();
  }

  // ---------- sales ----------
  async function loadSales() {
    $('salesCsv').href = '/api/sales?format=csv&' + q();
    const { orders, tax_months } = await api('/api/sales?' + q());
    const monthName = (k) => new Date(k + '-15T12:00:00').toLocaleDateString('en-US', { month: 'long', year: 'numeric' });
    $('taxBody').innerHTML = tax_months.length
      ? tax_months.map((m) => `<tr><td>${monthName(m.month)}</td><td class="num">${m.orders}</td><td class="num">${usd(m.gross_cents)}</td><td class="num">${usd(m.exempt_cents)}</td>
          <td class="num">${usd(m.taxable_cents)}</td><td class="num">${usd(m.tax_cents)}</td><td class="num">${m.refunded_cents ? usd(m.refunded_cents) : ''}</td></tr>`).join('')
      : `<tr><td colspan="7" class="empty">No paid orders for this year yet, so there is nothing to report. A return is still due for each period, even at $0.00.</td></tr>`;
    $('salesBody').innerHTML = orders.length
      ? orders.map((o) => {
          const where = o.delivery === 'ship' ? `Ship${o.ship_state ? ' to ' + esc(o.ship_state) : ''}${o.shipped ? ' (shipped)' : ''}` : `Pick up${o.handed_out ? ' (handed out)' : ''}`;
          return `<tr><td>${day(o.date)}</td><td>${esc(o.name)}<div class="hint">${esc(o.email)}</div></td><td>${esc(o.lines)}</td><td>${where}</td>
            <td class="num">${usd(o.items_cents)}</td><td class="num">${o.shipping_cents ? usd(o.shipping_cents) : ''}</td><td class="num">${usd(o.tax_cents)}</td><td>${pill(o.status, o.test)}</td></tr>`;
        }).join('')
      : `<tr><td colspan="8" class="empty">No orders for this year.</td></tr>`;
  }

  // ---------- expenses ----------
  function fillSelect(sel, list, withNew) {
    sel.innerHTML = list.map((x) => `<option>${esc(x)}</option>`).join('') + (withNew ? '<option value="__new">New folder...</option>' : '');
  }
  function syncPaidBy() {
    const f = $('expForm');
    $('paidByWrap').hidden = f.paid_how.value === meta.paid_how[0];
  }
  function openExpense(e) {
    const f = $('expForm');
    f.reset();
    $('expMsg').textContent = '';
    $('expFormTitle').textContent = e ? 'Edit expense' : 'Add an expense';
    f.id.value = e ? e.id : '';
    f.spent_on.value = e ? e.spent_on : new Date().toISOString().slice(0, 10);
    f.payee.value = e ? e.payee : '';
    f.category.value = e ? e.category : meta.categories[0];
    f.amount.value = e ? (e.amount_cents / 100).toFixed(2) : '';
    f.paid_how.value = e ? e.paid_how : meta.paid_how[0];
    f.paid_by.value = e ? e.paid_by || '' : '';
    f.note.value = e ? e.note || '' : '';
    $('expReceiptNow').textContent = e && e.receipt_name ? `Receipt on file: ${e.receipt_name}. Choose a file only to replace it.` : '';
    syncPaidBy();
    $('expFormCard').hidden = false;
    f.payee.focus();
  }
  async function loadExpenses() {
    $('expCsv').href = '/api/expenses?format=csv&' + q();
    ({ expenses } = await api('/api/expenses?' + q()));
    $('expBody').innerHTML = expenses.length
      ? expenses.map((e) => `<tr><td>${ymd(e.spent_on)}</td><td>${esc(e.payee)}${e.note ? `<div class="hint">${esc(e.note)}</div>` : ''}</td><td>${esc(e.category)}</td>
          <td class="num">${usd(e.amount_cents)}</td><td>${esc(e.paid_how)}${e.paid_by ? `<div class="hint">${esc(e.paid_by)}</div>` : ''}</td>
          <td>${e.receipt_name ? `<a href="/api/file?kind=receipt&view=1&id=${encodeURIComponent(e.id)}" target="_blank" rel="noopener">View</a>` : '<span class="hint">None</span>'}</td>
          <td style="white-space:nowrap;"><button class="link" data-edit="${esc(e.id)}">Edit</button> &nbsp; <button class="link" data-del="${esc(e.id)}" style="color:var(--red);">Delete</button></td></tr>`).join('')
      : `<tr><td colspan="7" class="empty">No expenses for this year yet. Use "Add an expense" to enter one.</td></tr>`;
    const total = expenses.reduce((t, e) => t + e.amount_cents, 0);
    $('expFoot').innerHTML = expenses.length ? `<tr><td colspan="3">Total</td><td class="num">${usd(total)}</td><td colspan="3"></td></tr>` : '';
  }

  // ---------- documents ----------
  function folderNames() {
    const set = new Set(meta.folders);
    docs.forEach((d) => set.add(d.folder));
    return [...set];
  }
  async function loadDocs() {
    ({ documents: docs } = await api('/api/docs'));
    fillSelect($('docForm').folderPick, folderNames(), true);
    const byFolder = {};
    docs.forEach((d) => (byFolder[d.folder] = byFolder[d.folder] || []).push(d));
    $('docList').innerHTML = folderNames()
      .map((f) => {
        const list = byFolder[f] || [];
        return `<div class="folder"><h2>${esc(f)} <span class="hint">${list.length} file${list.length === 1 ? '' : 's'}</span></h2>
          <div class="tablewrap" style="margin-bottom:0;"><table><thead><tr><th>Title</th><th>Date</th><th>File</th><th>Added</th><th></th></tr></thead><tbody>
          ${list.length ? list.map(docRow).join('') : '<tr><td colspan="5" class="empty">Nothing in this folder yet.</td></tr>'}
          </tbody></table></div></div>`;
      })
      .join('');
  }
  function docRow(d) {
    const link = (view) => `/api/file?kind=doc&id=${encodeURIComponent(d.id)}${view ? '&view=1' : ''}`;
    return `<tr data-doc="${esc(d.id)}"><td><a href="${link(true)}" target="_blank" rel="noopener">${esc(d.title)}</a>${d.note ? `<div class="hint">${esc(d.note)}</div>` : ''}</td>
      <td>${ymd(d.doc_date)}</td><td><a href="${link(false)}">${esc(d.file_name)}</a><div class="hint">${size(d.size)}</div></td>
      <td>${day(d.created_at)}<div class="hint">${esc(d.uploaded_by)}</div></td>
      <td style="white-space:nowrap;"><button class="link" data-docedit="${esc(d.id)}">Edit</button> &nbsp; <button class="link" data-docdel="${esc(d.id)}" style="color:var(--red);">Delete</button></td></tr>`;
  }
  function editDocRow(d) {
    const tr = document.querySelector(`tr[data-doc="${CSS.escape(d.id)}"]`);
    const opts = folderNames().map((f) => `<option${f === d.folder ? ' selected' : ''}>${esc(f)}</option>`).join('');
    tr.innerHTML = `<td colspan="5"><div class="form">
      <div><label>Title</label><input data-k="title" value="${esc(d.title)}"></div>
      <div><label>Folder</label><select data-k="folder">${opts}<option value="__new">New folder...</option></select></div>
      <div><label>Date on the document</label><input type="date" data-k="doc_date" value="${esc(d.doc_date || '')}"></div>
      <div class="wide"><label>Note</label><input data-k="note" value="${esc(d.note || '')}"></div>
      <div class="wide row" style="margin:0;"><button data-docsave="${esc(d.id)}">Save</button><button class="ghost" data-doccancel>Cancel</button><span class="msg err" data-docerr></span></div></div></td>`;
  }

  // ---------- events ----------
  document.addEventListener('click', async (ev) => {
    const t = ev.target;
    if (t.dataset.giftedit) openGift(giftList.find((g) => g.id === t.dataset.giftedit));
    if (t.dataset.giftdel) {
      const g = giftList.find((x) => x.id === t.dataset.giftdel);
      if (!confirm(`Delete the ${usd(g.amount_cents)} gift from ${g.name}${g.file_name ? ' and its attached copy' : ''}? This cannot be undone.`)) return;
      await api('/api/gifts/delete', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id: g.id }) }).catch((x) => alert(x.message));
      loadGifts();
    }
    if (t.dataset.edit) openExpense(expenses.find((e) => e.id === t.dataset.edit));
    if (t.dataset.del) {
      const e = expenses.find((x) => x.id === t.dataset.del);
      if (!confirm(`Delete the ${usd(e.amount_cents)} expense to ${e.payee}${e.receipt_name ? ' and its receipt' : ''}? This cannot be undone.`)) return;
      await api('/api/expenses/delete', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id: e.id }) }).catch((x) => alert(x.message));
      loadExpenses();
    }
    if (t.dataset.docedit) editDocRow(docs.find((d) => d.id === t.dataset.docedit));
    if (t.hasAttribute('data-doccancel')) loadDocs();
    if (t.dataset.docsave) {
      const tr = t.closest('tr');
      const v = (k) => tr.querySelector(`[data-k="${k}"]`).value;
      let folder = v('folder');
      if (folder === '__new') folder = (prompt('Name the new folder') || '').trim();
      if (!folder) return;
      try {
        await api('/api/docs/update', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id: t.dataset.docsave, title: v('title'), folder, doc_date: v('doc_date'), note: v('note') }) });
        loadDocs();
      } catch (x) {
        tr.querySelector('[data-docerr]').textContent = x.message;
      }
    }
    if (t.dataset.docdel) {
      const d = docs.find((x) => x.id === t.dataset.docdel);
      if (!confirm(`Delete "${d.title}" (${d.file_name})? The file is removed for good.`)) return;
      await api('/api/docs/delete', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id: d.id }) }).catch((x) => alert(x.message));
      loadDocs();
    }
  });

  $('giftNew').onclick = () => openGift(null);
  $('giftCancel').onclick = () => ($('giftFormCard').hidden = true);
  $('giftForm').method.onchange = syncMethod;
  $('giftForm').onsubmit = async (ev) => {
    ev.preventDefault();
    $('giftSave').disabled = true;
    $('giftMsg').className = 'wide msg';
    $('giftMsg').textContent = 'Saving...';
    try {
      await api('/api/gifts', { method: 'POST', body: new FormData($('giftForm')) });
      $('giftFormCard').hidden = true;
      const y = $('giftForm').received_on.value.slice(0, 4);
      if ($('year').querySelector(`option[value="${y}"]`)) $('year').value = y;
      loadGifts();
    } catch (x) {
      $('giftMsg').className = 'wide msg err';
      $('giftMsg').textContent = x.message;
    }
    $('giftSave').disabled = false;
  };
  $('expNew').onclick = () => openExpense(null);
  $('expCancel').onclick = () => ($('expFormCard').hidden = true);
  $('expForm').paid_how.onchange = syncPaidBy;
  $('expForm').onsubmit = async (ev) => {
    ev.preventDefault();
    $('expSave').disabled = true;
    $('expMsg').className = 'wide msg';
    $('expMsg').textContent = 'Saving...';
    try {
      await api('/api/expenses', { method: 'POST', body: new FormData($('expForm')) });
      $('expFormCard').hidden = true;
      const y = $('expForm').spent_on.value.slice(0, 4);
      if ($('year').querySelector(`option[value="${y}"]`)) $('year').value = y;
      loadExpenses();
    } catch (x) {
      $('expMsg').className = 'wide msg err';
      $('expMsg').textContent = x.message;
    }
    $('expSave').disabled = false;
  };

  $('docNew').onclick = () => {
    $('docForm').reset();
    $('docMsg').textContent = '';
    $('newFolderWrap').hidden = true;
    $('docFormCard').hidden = false;
  };
  $('docCancel').onclick = () => ($('docFormCard').hidden = true);
  $('docForm').folderPick.onchange = (ev) => ($('newFolderWrap').hidden = ev.target.value !== '__new');
  $('docForm').onsubmit = async (ev) => {
    ev.preventDefault();
    const f = $('docForm');
    const fd = new FormData();
    const folder = f.folderPick.value === '__new' ? f.newFolder.value.trim() : f.folderPick.value;
    if (!folder) {
      $('docMsg').className = 'wide msg err';
      $('docMsg').textContent = 'Name the new folder.';
      return;
    }
    fd.append('file', f.file.files[0]);
    fd.append('title', f.title.value);
    fd.append('folder', folder);
    fd.append('doc_date', f.doc_date.value);
    fd.append('note', f.note.value);
    $('docSave').disabled = true;
    $('docMsg').className = 'wide msg';
    $('docMsg').textContent = 'Uploading...';
    try {
      await api('/api/docs', { method: 'POST', body: fd });
      $('docFormCard').hidden = true;
      loadDocs();
    } catch (x) {
      $('docMsg').className = 'wide msg err';
      $('docMsg').textContent = x.message;
    }
    $('docSave').disabled = false;
  };

  $('year').onchange = show;
  $('withTest').onchange = show;
  window.addEventListener('hashchange', show);

  // ---------- start ----------
  (async () => {
    const me = await api('/api/me');
    if (!me.user) return location.replace('/admin/login');
    meta = me;
    $('who').innerHTML = `${esc(me.user.name)} <button id="out">Sign out</button>`;
    $('out').onclick = async () => {
      await fetch('/api/logout', { method: 'POST' });
      location.replace('/admin/login');
    };
    const now = new Date().getFullYear();
    for (let y = now; y >= 2026; y--) $('year').insertAdjacentHTML('beforeend', `<option value="${y}">${y}</option>`);
    fillSelect($('expForm').category, meta.categories);
    fillSelect($('expForm').paid_how, meta.paid_how);
    fillSelect($('giftForm').method, meta.gift_methods);
    show();
  })();
})();
