// Package stats counts requests per route.
package stats

import "sync"

// Counter is safe for use by many goroutines.
type Counter struct {
	mu   sync.Mutex
	hits map[string]int
}

func NewCounter() *Counter {
	return &Counter{hits: make(map[string]int)}
}

// Snapshot returns a copy of the counts per route.
func (c *Counter) Snapshot() map[string]int {
	c.mu.Lock()
	defer c.mu.Unlock()
	out := make(map[string]int, len(c.hits))
	for k, v := range c.hits {
		out[k] = v
	}
	return out
}

// Hit counts one request for route.
func (c *Counter) Hit(route string) {
	c.mu.Lock()
	defer c.mu.Unlock()
	c.hits[route]++
}
