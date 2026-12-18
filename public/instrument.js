'use strict';
const deskMarket = (() => {
  const tabs = [...document.querySelectorAll('.asset-tabs a:not(.home-link)')];
  const requested = new URLSearchParams(location.search).get('symbol')?.toUpperCase();
  const current = tabs.find(a => a.textContent === requested) || tabs[0];
  const symbol = current.textContent;
  const digits = symbol === 'XRP' ? 4 : 2;
  current.setAttribute('aria-current', 'page');
  for (const tab of tabs) tab.setAttribute('aria-label', tab.textContent + ' / USDT');
  const instrument = symbol + '-USDT';
  const key = name => symbol === 'ETH' ? name : symbol + ':' + name;
  if (symbol !== 'ETH') {
    document.querySelector('.source-options').hidden = true;
    document.querySelector('[aria-controls="etfPanel"]').hidden = true;
    for (const el of document.querySelectorAll('title, .brand__text, h1, #outlookHeading, .workspace-footer > span:first-child')) {
      el.firstChild.nodeValue = el.firstChild.nodeValue.replace('ETH', symbol);
    }
    for (const el of document.querySelectorAll('.brand, #mini, #marketChart')) {
      el.setAttribute('aria-label', el.getAttribute('aria-label').replace('ETH', symbol));
    }
  }
  return { symbol, instrument, key, digits, priceFormat: {type: 'price', precision: digits, minMove: 1 / 10 ** digits} };
})();
