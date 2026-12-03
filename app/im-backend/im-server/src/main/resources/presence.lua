-- All keys share {presence}; one atomic decision and publication for every transition.
-- Session ZSET scores are authoritative leases; HASH TTLs carry diagnostic metadata.
local prefix = ARGV[1]
local operation = ARGV[2]
local time = redis.call('TIME')
local now = tonumber(time[1]) * 1000 + math.floor(tonumber(time[2]) / 1000)
local function sessionsKey(userId) return prefix .. 'user:' .. userId .. ':sessions' end
local function reconcile(userId)
    local key = sessionsKey(userId)
    redis.call('ZREMRANGEBYSCORE', key, '-inf', now)
    local first = redis.call('ZRANGE', key, 0, 0, 'WITHSCORES')
    local status = 'OFFLINE'
    if #first > 0 then
        status = 'ONLINE'
        redis.call('ZADD', KEYS[1], first[2], userId)
    else
        redis.call('ZREM', KEYS[1], userId)
    end
    local previous = redis.call('HGET', KEYS[2], userId) or 'OFFLINE'
    if previous ~= status then
        if status == 'ONLINE' then redis.call('HSET', KEYS[2], userId, status)
        else redis.call('HDEL', KEYS[2], userId) end
        local version = redis.call('INCR', KEYS[3])
        redis.call('PUBLISH', KEYS[4], cjson.encode({cmd='PRESENCE_CHANGED', data={
            userId=userId, status=status, updatedAt=now, version=version}}))
    end
    return status
end

local users = {}
local accepted = true
if operation == 'snapshot' then
    -- Read-only snapshot: avoid O(N) writes/publishes inside single-threaded Redis Lua.
    local online = redis.call('HGETALL', KEYS[2])
    local onlineSet = {}
    for i = 1, #online, 2 do
        onlineSet[online[i]] = online[i + 1]
    end
    for i = 3, #ARGV do
        local uid = ARGV[i]
        if onlineSet[uid] == 'ONLINE' then
            local latest = redis.call('ZRANGE', sessionsKey(uid), -1, -1, 'WITHSCORES')
            users[uid] = (#latest > 0 and tonumber(latest[2]) > now) and 'ONLINE' or 'OFFLINE'
        else
            users[uid] = 'OFFLINE'
        end
    end
elseif operation == 'cleanup' then
    local due = redis.call('ZRANGEBYSCORE', KEYS[1], '-inf', now, 'LIMIT', 0, 256)
    for _, userId in ipairs(due) do reconcile(userId) end
else
    local userId, sessionId = ARGV[3], ARGV[4]
    local key = sessionsKey(userId)
    local sessionKey = prefix .. 'session:' .. sessionId
    -- Expiration is a real transition even when a replacement connects at the same instant.
    reconcile(userId)
    if operation == 'connect' or operation == 'heartbeat' then
        local expiry = math.min(now + tonumber(ARGV[5]), tonumber(ARGV[8]))
        local score = redis.call('ZSCORE', key, sessionId)
        accepted = expiry > now and (operation == 'connect' or (score and tonumber(score) > now))
        if accepted then
            if not score then redis.call('HSET', sessionKey, 'connectedAt', now) end
            redis.call('HSET', sessionKey, 'userId', userId, 'clientId', ARGV[6],
                'deviceType', ARGV[7], 'lastHeartbeatAt', now)
            redis.call('PEXPIREAT', sessionKey, expiry)
            redis.call('ZADD', key, expiry, sessionId)
        end
    elseif operation == 'disconnect' then
        redis.call('ZREM', key, sessionId)
        redis.call('DEL', sessionKey)
    end
    users[userId] = reconcile(userId)
end
return cjson.encode({users=users, timestamp=now,
    version=tonumber(redis.call('GET', KEYS[3]) or '0'), accepted=accepted and true or false})
