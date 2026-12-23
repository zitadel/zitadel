-- KEYS: [1]: lease key; [>1]: index keys.

-- Objects which are being loaded can't be found by their keys yet.
-- They are not set afterwards, because their lease is revoked.
redis.call("UNLINK", KEYS[1])

local n = #KEYS
for i = 2, n do -- offset to the second element to skip the lease key
    local result = redis.call("GET", KEYS[i])
    -- a key that isn't cached (anymore) must not stop the invalidation of the remaining keys
    if result ~= false then
        remove(tostring(result))
    end
end
