// Package cache keeps recent lookups in memory.
package cache

import "sync"

// Cache is safe for use by many goroutines.
type Cache struct {
	mu    sync.Mutex
	items map[string]string
}

func New() *Cache {
	return &Cache{items: make(map[string]string)}
}

func (c *Cache) Get(key string) (string, bool) {
	c.mu.Lock()
	defer c.mu.Unlock()
	v, ok := c.items[key]
	return v, ok
}

func (c *Cache) Set(key, value string) {
	c.mu.Lock()
	defer c.mu.Unlock()
	c.items[key] = value
}
