-- The lease is stored as object with a nil UUID and without keys.
-- It may be deleted at any time, for example by prune. A new lease never has the same payload as a deleted one.
-- No lease is returned if another process creates it at the same time.
with existing as (
	select payload
	from cache.objects
	where cache_name = $1
		and id = '00000000-0000-0000-0000-000000000000'
), created as (
	insert into cache.objects (cache_name, id, payload)
	select $1, '00000000-0000-0000-0000-000000000000', to_jsonb(gen_random_uuid())
	where not exists (select 1 from existing)
	on conflict (cache_name, id) do nothing
	returning payload
)
select payload #>> '{}' from existing
union all
select payload #>> '{}' from created
;
