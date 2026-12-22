-- KEYS: [1]: index key; [2]: lease key.
-- Returns {object} or {false, lease} on a cache miss.
local new_lease = ARGV[2] -- used if there is no lease yet, must be unique
local lease_ttl = tonumber(ARGV[3]) -- in seconds

local object = get()
if not (object == nil) then
    return {object}
end

local lease = getCall("GET", KEYS[2])
if lease == nil then
    lease = new_lease
    redis.call("SET", KEYS[2], lease, "EX", lease_ttl)
end
return {false, lease}
