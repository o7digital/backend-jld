const message = document.querySelector('#message');
const products = document.querySelector('#products');
const inventory = document.querySelector('#inventory');
const empty = document.querySelector('#empty');
const form = document.querySelector('#product');
const importForm = document.querySelector('#import');
const orders = document.querySelector('#orders');
const ordersTable = document.querySelector('#orders-table');
const emptyOrders = document.querySelector('#orders-empty');
const switches = [...document.querySelectorAll('[data-setting]')];
const currency = new Intl.NumberFormat('es-MX', { style: 'currency', currency: 'MXN' });
const localDate = new Intl.DateTimeFormat('sv-SE', { dateStyle: 'short', timeStyle: 'short', timeZone: 'America/Mexico_City' });
let working = false;

async function request(path = '', method = 'GET', body) {
  const response = await fetch(`/api/admin${path}`, { method, headers: body ? { 'Content-Type': 'application/json' } : {}, body: body && JSON.stringify(body) });
  const data = await response.json();
  if (!response.ok) throw new Error(data.error || 'No se pudo guardar.');
  return data;
}

function notify(text, error = false) {
  message.textContent = text;
  message.classList.toggle('error', error);
}

function edit(item) {
  const { sku, brand, name, variant, image, collection, description, demo, priceCents, santaFe, polanco, active, offer } = item;
  const fields = { sku, brand, name, variant, image, collection, description, santaFe, polanco, price: priceCents / 100,
    offerPrice: offer ? offer.priceCents / 100 : '', start: offer ? localDate.format(new Date(offer.startsAt)).replace(' ', 'T') : '',
    end: offer ? localDate.format(new Date(offer.endsAt)).replace(' ', 'T') : '' };
  for (const [key, value] of Object.entries(fields)) form.elements.namedItem(key).value = value;
  form.elements.namedItem('active').checked = active;
  form.elements.namedItem('demo').checked = demo;
  form.elements.namedItem('sku').readOnly = true;
  form.elements.namedItem('name').focus();
}

async function load() {
  const snapshot = await request();
  for (const checkbox of switches) checkbox.checked = snapshot.settings[checkbox.dataset.setting];
  inventory.hidden = !snapshot.products.length;
  empty.hidden = !inventory.hidden;
  empty.textContent = 'El catálogo está vacío.';
  products.replaceChildren();
  for (const item of snapshot.products) {
    const row = products.insertRow();
    for (const value of [item.sku, item.name, currency.format(item.priceCents / 100), item.santaFe, item.polanco, item.active ? 'Activo' : 'Oculto']) {
      row.insertCell().textContent = value;
    }
    const button = document.createElement('button');
    button.type = 'button';
    button.textContent = 'Editar';
    button.onclick = () => edit(item);
    row.insertCell().append(button);
  }
  ordersTable.hidden = !snapshot.orders.length;
  emptyOrders.hidden = !ordersTable.hidden;
  emptyOrders.textContent = 'Todavía no hay pedidos.';
  orders.replaceChildren();
  const states = { awaiting_payment: 'Pendiente de pago', payment_pending: 'Stripe pendiente', paid: 'Pagado en Stripe de prueba', cancelled: 'Cancelado', expired: 'Vencido' };
  for (const order of snapshot.orders) {
    const row = orders.insertRow();
    const appointment = order.appointment ? `${order.appointment.name} · ${localDate.format(new Date(order.appointment.starts_at))}` : '—';
    for (const value of [order.id, order.salon === 'polanco' ? 'Polanco' : 'Santa Fe', appointment, currency.format(order.totalCents / 100), states[order.state]]) {
      row.insertCell().textContent = value;
    }
  }
}

async function change(action, success) {
  if (working) return;
  working = true;
  const controls = [...switches, ...document.querySelectorAll('button[type=submit]')];
  for (const control of controls) control.disabled = true;
  try {
    await action();
    await load();
    notify(success);
  } catch (error) {
    await load().catch(() => {});
    notify(error.message, true);
  } finally {
    working = false;
    for (const control of controls) control.disabled = false;
  }
}

for (const checkbox of switches) checkbox.onchange = () => change(
  () => request('/settings', 'PUT', { key: checkbox.dataset.setting, enabled: checkbox.checked }), 'Disponibilidad guardada.');

form.onreset = () => { form.elements.namedItem('sku').readOnly = false; };
form.onsubmit = (event) => {
  event.preventDefault();
  const { sku, brand, name, variant, image, collection, description, demo, price, santaFe, polanco, active, offerPrice, start, end } = Object.fromEntries(new FormData(form));
  if ((offerPrice || start || end) && !(offerPrice && start && end)) return notify('Completa el precio y las dos fechas de la oferta.', true);
  const toUtc = (value) => new Date(`${value}:00-06:00`).toISOString();
  const cents = (value) => Math.round(Number(value) * 100);
  const offer = offerPrice ? { priceCents: cents(offerPrice), startsAt: toUtc(start), endsAt: toUtc(end) } : null;
  const product = { sku, brand, name, variant, image, collection, description, demo: Boolean(demo), priceCents: cents(price), santaFe: Number(santaFe), polanco: Number(polanco), active: Boolean(active), offer };
  void change(() => request('/products', 'PUT', { products: [product] }), 'Referencia guardada.');
};

importForm.onsubmit = (event) => {
  event.preventDefault();
  const file = new FormData(importForm).get('catalog');
  void change(async () => {
    if (file.size > 500_000) throw new Error('El archivo supera 500 KB.');
    let batch;
    try { batch = JSON.parse(await file.text()); } catch { throw new Error('El archivo debe ser JSON válido.'); }
    await request('/products', 'PUT', { products: batch });
    importForm.reset();
  }, 'Catálogo importado.');
};

load().then(() => switches.forEach((control) => { control.disabled = false; })).catch((error) => notify(error.message, true));
