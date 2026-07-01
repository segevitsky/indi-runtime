import { describe, it, expect } from 'vitest';
import { createFlowRegistry } from './flows.ts';

describe('createFlowRegistry', () => {
  describe('subsequence matching', () => {
    it('tags a trace that contains the defined steps in order', () => {
      const reg = createFlowRegistry();
      reg.define('checkout', ['/api/cart', '/api/checkout']);

      // Extra steps in between are allowed (subsequence, not contiguous).
      const tags = reg.matchTrace(['/api/cart', '/api/recommendations', '/api/checkout']);
      expect(tags).toHaveLength(1);
      expect(tags[0].name).toBe('checkout');
      expect(tags[0].matched).toBe(true);
    });

    it('does not tag an out-of-order trace', () => {
      const reg = createFlowRegistry();
      reg.define('checkout', ['/api/cart', '/api/checkout']);
      expect(reg.matchTrace(['/api/checkout', '/api/cart'])).toHaveLength(0);
    });

    it('does not tag a trace missing a step', () => {
      const reg = createFlowRegistry();
      reg.define('checkout', ['/api/cart', '/api/checkout']);
      expect(reg.matchTrace(['/api/cart'])).toHaveLength(0);
    });
  });

  describe('conversion goal', () => {
    it('marks converted when an explicit goal is reached after the steps', () => {
      const reg = createFlowRegistry();
      reg.define('search-to-buy', ['/api/search', '/api/product'], { goal: '/api/checkout' });

      const reached = reg.matchTrace(['/api/search', '/api/product', '/api/checkout']);
      expect(reached[0].converted).toBe(true);
    });

    it('marks not-converted when the goal is absent', () => {
      const reg = createFlowRegistry();
      reg.define('search-to-buy', ['/api/search', '/api/product'], { goal: '/api/checkout' });

      const dropped = reg.matchTrace(['/api/search', '/api/product']);
      expect(dropped[0].matched).toBe(true);
      expect(dropped[0].converted).toBe(false);
    });

    it('defaults the goal to the last step (matched implies converted)', () => {
      const reg = createFlowRegistry();
      reg.define('checkout', ['/api/cart', '/api/checkout']);
      const tags = reg.matchTrace(['/api/cart', '/api/checkout']);
      expect(tags[0].converted).toBe(true);
    });
  });

  describe('templating', () => {
    it('templates defined steps so they match templated trace steps', () => {
      const reg = createFlowRegistry();
      reg.define('view-user', ['/api/users/123', '/api/users/123/orders']);

      const flow = reg.getFlows()[0];
      expect(flow.steps).toEqual(['/api/users/:id', '/api/users/:id/orders']);

      const tags = reg.matchTrace(['/api/users/:id', '/api/users/:id/orders']);
      expect(tags).toHaveLength(1);
    });
  });

  describe('multiple flows', () => {
    it('returns a tag per matched flow only', () => {
      const reg = createFlowRegistry();
      reg.define('a', ['/api/a']);
      reg.define('b', ['/api/b']);
      reg.define('c', ['/api/zzz']); // not in trace

      const tags = reg.matchTrace(['/api/a', '/api/b']);
      expect(tags.map((t) => t.name).sort()).toEqual(['a', 'b']);
    });

    it('clear() removes all definitions', () => {
      const reg = createFlowRegistry();
      reg.define('a', ['/api/a']);
      reg.clear();
      expect(reg.getFlows()).toHaveLength(0);
      expect(reg.matchTrace(['/api/a'])).toHaveLength(0);
    });
  });
});
