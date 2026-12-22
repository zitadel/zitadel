-- Waits for all transactions that are setting an object with this lease.
-- The objects must be invalidated by a separate statement afterwards,
-- because this one doesn't see what these transactions have set.
delete from cache.objects
where cache_name = $1
	and id = '00000000-0000-0000-0000-000000000000'
;
