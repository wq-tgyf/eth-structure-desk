(function(root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.QuoteState = factory();
})(typeof window !== 'undefined' ? window : this, () => ({
  accept(previous, quote, now = Date.now()) {
    const t = quote && quote.source && quote.source.quoteAt;
    if (!quote || !quote.ok || !Number.isFinite(t) || now - t > 30000 || now - t < -5000 ||
      !quote.price || !Number.isFinite(quote.price.last) || quote.price.last <= 0) return null;
    if (previous && t < previous.source.quoteAt) return null;
    return quote;
  },
}));
