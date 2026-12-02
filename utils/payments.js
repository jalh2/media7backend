const { fail, number, money } = require('./validation');
const tender = (body, totalUSD, exchangeRate) => {
  const currency = body.currency || 'USD';
  const changeCurrency = body.changeCurrency || (currency === 'LRD' ? 'LRD' : 'USD');
  if (!['USD', 'LRD', 'BOTH'].includes(currency) || !['USD', 'LRD'].includes(changeCurrency)) fail(400, 'Invalid payment currency');
  const amountReceivedUSD = number(body.amountReceivedUSD ?? 0, 'amountReceivedUSD');
  const amountReceivedLRD = number(body.amountReceivedLRD ?? 0, 'amountReceivedLRD');
  if ((currency === 'USD' && amountReceivedLRD) || (currency === 'LRD' && amountReceivedUSD)) fail(400, 'Payment amounts do not match currency');
  const received = amountReceivedUSD + amountReceivedLRD / exchangeRate;
  if (money(received) < totalUSD) fail(400, 'Insufficient payment');
  const change = money(Math.max(0, received - totalUSD) * (changeCurrency === 'LRD' ? exchangeRate : 1));
  const paymentMethod = body.paymentMethod || 'Cash';
  if (!['Cash', 'POS', 'Mobile Money'].includes(paymentMethod)) fail(400, 'Invalid payment method');
  return { currency, amountReceivedUSD, amountReceivedLRD, change, changeCurrency, paymentMethod };
};
const cart = body => {
  if (!Array.isArray(body.items) || !body.items.length || body.items.length > 100) fail(400, 'items must contain 1 to 100 products');
  const { id, text } = require('./validation');
  const seen = new Set();
  return body.items.map((item, index) => {
    if (!item || typeof item !== 'object') fail(400, 'Invalid cart item');
    if (item.external) {
      const name = text(item.name, 'item name', 200);
      const quantity = number(item.quantity, 'quantity', 1, true);
      const priceUSD = number(item.priceUSD, 'priceUSD');
      const profitUSD = number(item.profitUSD ?? 0, 'profitUSD');
      if (profitUSD > money(priceUSD * quantity)) fail(400, 'Item profit cannot exceed its price');
      return { external: true, name, quantity, priceUSD, profitUSD };
    }
    const product = id(item.product, 'product');
    if (seen.has(product)) fail(400, 'Duplicate cart product');
    seen.add(product);
    return { product, quantity: number(item.quantity, 'quantity', 1, true) };
  });
};
const verifyOfflineReceipt = (receipt, calculated) => {
  if (!receipt || typeof receipt !== 'object' || Array.isArray(receipt) || receipt.version !== 1 || !Array.isArray(receipt.productsSold) || !receipt.productsSold.length || receipt.productsSold.length > 100) fail(400, 'Invalid offline receipt');
  const fields = ['store', 'subtotalUSD', 'discountUSD', 'totalUSD', 'totalLRD', 'exchangeRate', 'currency', 'paymentMethod', 'amountReceivedUSD', 'amountReceivedLRD', 'change', 'changeCurrency'];
  for (const field of fields) {
    if (receipt[field] !== calculated[field]) fail(409, `Offline receipt conflict: ${field} changed; review required`);
  }
  if ((receipt.deliveryFeeUSD ?? 0) !== calculated.deliveryFeeUSD) fail(409, 'Offline receipt conflict: deliveryFeeUSD changed; review required');
  if (receipt.productsSold.length !== calculated.productsSold.length) fail(409, 'Offline receipt conflict: sale lines changed; review required');
  for (let index = 0; index < calculated.productsSold.length; index++) {
    const expected = receipt.productsSold[index];
    if (!expected || typeof expected !== 'object') fail(400, 'Invalid offline receipt line');
    const actual = calculated.productsSold[index];
    for (const field of ['product', 'productName', 'itemID', 'quantity', 'priceAtSaleUSD', 'netUnitUSD', 'netLineUSD']) {
      const value = field === 'product' ? (actual[field] == null ? null : String(actual[field])) : actual[field];
      if ((expected[field] ?? null) !== value) fail(409, `Offline receipt conflict: sale line ${field} changed; review required`);
    }
  }
};
module.exports = { tender, cart, verifyOfflineReceipt };
