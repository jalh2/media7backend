const fail = (status, message) => { const error = new Error(message); error.status = status; throw error; };
const money = value => Math.round((value + Number.EPSILON) * 100) / 100;
const number = (value, field) => {
  if (typeof value === 'string' && value.trim()) value = Number(value);
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0 || value > 1e9) fail(400, `Invalid ${field}`);
  return value;
};
const amount = (value, field) => money(number(value, field));
const checkCurrency = (shop, body) => {
  if (!shop.dualCurrency && ((body.currency || 'USD') !== 'USD' || (body.changeCurrency || 'USD') !== 'USD' || Number(body.amountReceivedLRD || 0))) fail(400, 'This store accepts USD only');
};
const tender = (body, totalUSD, exchangeRate, totalLRD = money(totalUSD * exchangeRate), pricingCurrency = 'USD') => {
  const currency = body.currency || 'USD';
  const changeCurrency = body.changeCurrency || (currency === 'LRD' ? 'LRD' : 'USD');
  if (!['USD', 'LRD', 'BOTH'].includes(currency) || !['USD', 'LRD', 'BOTH'].includes(changeCurrency)) fail(400, 'Invalid payment currency');
  const amountReceivedUSD = amount(body.amountReceivedUSD ?? 0, 'amountReceivedUSD');
  const amountReceivedLRD = amount(body.amountReceivedLRD ?? 0, 'amountReceivedLRD');
  if ((currency === 'USD' && amountReceivedLRD) || (currency === 'LRD' && amountReceivedUSD)) fail(400, 'Payment amounts do not match currency');
  const nativeLRD = pricingCurrency === 'LRD';
  const received = nativeLRD ? amountReceivedLRD + amountReceivedUSD * exchangeRate : amountReceivedUSD + amountReceivedLRD / exchangeRate;
  const due = nativeLRD ? totalLRD : totalUSD;
  if (received + 1e-9 < due) fail(400, 'Insufficient payment');
  const remaining = Math.max(0, received - due);
  let changeUSD = 0;
  let changeLRD = 0;
  if (changeCurrency === 'USD') changeUSD = money(nativeLRD ? remaining / exchangeRate : remaining);
  else if (changeCurrency === 'LRD') changeLRD = money(nativeLRD ? remaining : remaining * exchangeRate);
  else {
    changeUSD = amount(body.changeUSD ?? 0, 'changeUSD');
    const remainder = nativeLRD ? remaining - changeUSD * exchangeRate : (remaining - changeUSD) * exchangeRate;
    if (money(remainder) < 0) fail(400, 'USD change exceeds the change due');
    changeLRD = money(Math.max(0, remainder));
  }
  if (body.changeLRD !== undefined && amount(body.changeLRD, 'changeLRD') !== changeLRD) fail(400, 'LRD change does not match the remaining change due');
  const paymentMethod = body.paymentMethod || 'Cash';
  if (!['Cash', 'POS', 'Mobile Money'].includes(paymentMethod)) fail(400, 'Invalid payment method');
  return { currency, paymentMethod, amountReceivedUSD, amountReceivedLRD, changeCurrency, changeUSD, changeLRD, change: changeCurrency === 'LRD' ? changeLRD : changeUSD };
};
const calculateSale = (shop, input, body, exchangeRate, withTender = true, legacyUSD = false) => {
  number(exchangeRate, 'exchange rate');
  if (!exchangeRate) fail(409, 'Configure an exchange rate before recording sales');
  if (body.currency === 'CREDIT') fail(400, 'Credit sales are no longer supported');
  checkCurrency(shop, body);
  const pricingCurrency = body.currency === 'LRD' && !legacyUSD ? 'LRD' : 'USD';
  const nativeLRD = pricingCurrency === 'LRD';
  const lines = input.map(line => {
    const priceUSD = amount(line.priceAtSaleUSD, 'selling price');
    const costUSD = amount(line.unitCostUSD ?? 0, 'unit cost');
    const priceLRD = line.priceAtSaleLRD == null ? money(priceUSD * exchangeRate) : amount(line.priceAtSaleLRD, 'LRD selling price');
    const costLRD = line.unitCostLRD == null ? money(costUSD * exchangeRate) : amount(line.unitCostLRD, 'LRD unit cost');
    return { ...line, priceAtSaleUSD: nativeLRD ? priceLRD / exchangeRate : priceUSD, priceAtSaleLRD: nativeLRD ? priceLRD : money(priceUSD * exchangeRate), unitCostUSD: nativeLRD ? costLRD / exchangeRate : costUSD, unitCostLRD: nativeLRD ? costLRD : money(costUSD * exchangeRate) };
  });
  const gross = line => money((nativeLRD ? line.priceAtSaleLRD : line.priceAtSaleUSD) * line.quantity);
  const subtotal = number(money(lines.reduce((sum, line) => sum + gross(line), 0)), 'subtotal');
  let discount = amount(body.discountUSD ?? 0, 'discountUSD');
  if (nativeLRD) discount = money(discount * exchangeRate);
  if (body.discountPercent !== undefined) {
    if (discount) fail(400, 'Use only one discount type');
    const percent = number(body.discountPercent, 'discountPercent');
    if (percent > 100) fail(400, 'Discount cannot exceed 100%');
    discount = money(subtotal * percent / 100);
  }
  if (discount && !shop.allowDiscounts) fail(403, 'Discounts are disabled for this shop');
  if (discount > subtotal) fail(400, 'Discount exceeds subtotal');
  const deliveryInput = amount(body.deliveryFeeUSD ?? 0, 'deliveryFeeUSD');
  const delivery = nativeLRD ? money(deliveryInput * exchangeRate) : deliveryInput;
  const goods = money(subtotal - discount);
  const total = number(money(goods + delivery), 'total');
  const totalUSD = nativeLRD ? money(total / exchangeRate) : total;
  const totalLRD = nativeLRD ? total : money(total * exchangeRate);
  const deliveryFeeUSD = nativeLRD ? money(delivery / exchangeRate) : delivery;
  const deliveryFeeLRD = nativeLRD ? delivery : money(delivery * exchangeRate);
  const goodsUSD = money(totalUSD - deliveryFeeUSD);
  const goodsLRD = money(totalLRD - deliveryFeeLRD);
  const subtotalUSD = nativeLRD ? money(subtotal / exchangeRate) : subtotal;
  const subtotalLRD = nativeLRD ? subtotal : money(subtotal * exchangeRate);
  let cumulative = 0;
  let allocatedUSD = 0;
  let allocatedLRD = 0;
  for (const line of lines) {
    cumulative = money(cumulative + gross(line));
    const netUSD = subtotal ? money(cumulative / subtotal * goodsUSD) : 0;
    const netLRD = subtotal ? money(cumulative / subtotal * goodsLRD) : 0;
    line.netLineUSD = money(netUSD - allocatedUSD);
    line.netUnitUSD = line.netLineUSD / line.quantity;
    line.netLineLRD = money(netLRD - allocatedLRD);
    line.netUnitLRD = line.netLineLRD / line.quantity;
    line.costLineUSD = money(line.unitCostUSD * line.quantity);
    line.costLineLRD = money(line.unitCostLRD * line.quantity);
    allocatedUSD = netUSD;
    allocatedLRD = netLRD;
  }
  const profitUSD = money(deliveryFeeUSD + lines.reduce((sum, line) => sum + money(line.netLineUSD - line.costLineUSD), 0));
  const profitLRD = money(deliveryFeeLRD + lines.reduce((sum, line) => sum + money(line.netLineLRD - line.costLineLRD), 0));
  return { currencyVersion: 1, dualCurrency: Boolean(shop.dualCurrency), pricingCurrency, productsSold: lines, subtotalUSD, subtotalLRD, discountUSD: money(subtotalUSD - goodsUSD), discountLRD: money(subtotalLRD - goodsLRD), deliveryFeeUSD, deliveryFeeLRD, totalUSD, totalLRD, profitUSD, profitLRD, exchangeRate, ...(withTender ? tender(body, totalUSD, exchangeRate, totalLRD, pricingCurrency) : {}) };
};
const refundLine = (line, quantity, exchangeRate, returned = line.returnedQuantity || 0) => {
  const fraction = value => money(money(value * (returned + quantity) / line.quantity) - money(value * returned / line.quantity));
  const netLineUSD = fraction(line.netLineUSD);
  const netLineLRD = line.netLineLRD == null ? money(netLineUSD * exchangeRate) : fraction(line.netLineLRD);
  return { product: line.product, itemID: line.itemID, productName: line.productName, quantity, priceAtSaleUSD: line.priceAtSaleUSD, priceAtSaleLRD: line.priceAtSaleLRD ?? money(line.priceAtSaleUSD * exchangeRate), unitCostUSD: line.unitCostUSD || 0, unitCostLRD: line.unitCostLRD ?? money((line.unitCostUSD || 0) * exchangeRate), netLineUSD, netUnitUSD: netLineUSD / quantity, netLineLRD, netUnitLRD: netLineLRD / quantity, costLineUSD: fraction(line.costLineUSD ?? money((line.unitCostUSD || 0) * line.quantity)), costLineLRD: fraction(line.costLineLRD ?? money((line.unitCostLRD ?? (line.unitCostUSD || 0) * exchangeRate) * line.quantity)) };
};
module.exports = { calculateSale, tender, refundLine, checkCurrency, money };
