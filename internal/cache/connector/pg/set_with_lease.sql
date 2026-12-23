with lease as (
	-- With the lock, the lease can't be revoked before the object is visible to the invalidation.
	-- No row is returned if the lease was revoked while waiting for the lock.
	select 1
	from cache.objects
	where cache_name = $1
		and id = '00000000-0000-0000-0000-000000000000'
		and payload = to_jsonb($4::text)
	for share
), object as (
	insert into cache.objects (cache_name, payload)
	select $1, $3::jsonb
	from lease
	returning id
)
insert into cache.string_keys (
	cache_name,
	index_id,
	index_key,
	object_id
)
select $1, keys.index_id, keys.index_key, id as object_id
from object, jsonb_to_recordset($2) keys (
	index_id bigint,
	index_key text
)
on conflict (cache_name, index_id, index_key) do
	update set object_id = EXCLUDED.object_id
;
