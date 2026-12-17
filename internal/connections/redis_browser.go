package connections

import (
	"context"
	"crypto/rand"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"math"
	"sort"
	"strconv"
	"strings"
	"unicode"
	"unicode/utf8"

	"github.com/redis/go-redis/v9"
)

const redisValueLimit = 64 << 10
const redisCollectionLimit = 128

type RedisRequest struct {
	Cursor   string `json:"cursor"`
	Search   string `json:"search"`
	Key      string `json:"key"`
	Name     string `json:"name"`
	Encoding string `json:"encoding"`
	Value    string `json:"value"`
	Version  string `json:"version"`
}

type RedisResult struct {
	Keys    []RedisKey   `json:"keys,omitempty"`
	Cursor  string       `json:"cursor,omitempty"`
	Detail  *RedisDetail `json:"detail,omitempty"`
	Renamed *RedisKey    `json:"renamed,omitempty"`
	Saved   bool         `json:"saved,omitempty"`
}

type RedisKey struct {
	ID       string `json:"id"`
	Name     string `json:"name"`
	Encoding string `json:"encoding"`
	Type     string `json:"type"`
	Preview  string `json:"preview"`
	Size     *int64 `json:"size"`
	TTL      *int64 `json:"ttl"`
}

type RedisDetail struct {
	Key      RedisKey `json:"key"`
	Value    string   `json:"value"`
	Encoding string   `json:"encoding"`
	Version  string   `json:"version,omitempty"`
	Note     string   `json:"note,omitempty"`
}

func redisText(s string, multiline bool) (string, string) {
	if !utf8.ValidString(s) || strings.ContainsFunc(s, func(r rune) bool {
		return unicode.IsControl(r) && !(multiline && (r == '\t' || r == '\n'))
	}) {
		return hex.EncodeToString([]byte(s)), "hex"
	}
	return s, "text"
}

func newRedisKey(key, kind string) RedisKey {
	name, encoding := redisText(key, false)
	return RedisKey{ID: hex.EncodeToString([]byte(key)), Name: name, Encoding: encoding, Type: kind}
}

func redisMetadata(cmd *redis.Cmd) *int64 {
	if n, err := cmd.Int64(); err == nil {
		return &n
	}
	return nil
}

func redisCollectCommand(kind string) string {
	switch kind {
	case "list":
		return "LLEN"
	case "hash":
		return "HLEN"
	case "set":
		return "SCARD"
	case "zset":
		return "ZCARD"
	case "stream":
		return "XLEN"
	}
	return ""
}

func redisListKeys(ctx context.Context, client *redis.Client, request RedisRequest) (*RedisResult, error) {
	cursor := uint64(0)
	if request.Cursor != "" {
		var err error
		if cursor, err = strconv.ParseUint(request.Cursor, 10, 64); err != nil {
			return nil, errors.New("Redis 扫描游标无效")
		}
	}
	match := "*"
	if request.Search != "" {
		escaped := strings.NewReplacer("\\", "\\\\", "*", "\\*", "?", "\\?", "[", "\\[", "]", "\\]").Replace(request.Search)
		match = "*" + escaped + "*"
	}
	result := &RedisResult{}
	var names []string
	// Bound the work per request, including filters that match very few keys.
	for i := 0; i < 12; i++ {
		keys, next, err := client.Scan(ctx, cursor, match, 128).Result()
		if err != nil {
			return nil, err
		}
		names = append(names, keys...)
		cursor = next
		if cursor == 0 || len(names) >= 64 {
			break
		}
	}
	result.Cursor = strconv.FormatUint(cursor, 10)
	type entry struct {
		name string
		kind *redis.StatusCmd
		size *redis.Cmd
		ttl  *redis.Cmd
	}
	entries := make([]entry, 0, len(names))
	seen := make(map[string]bool)
	pipe := client.Pipeline()
	budget := 0
	for _, key := range names {
		if seen[key] {
			continue
		}
		budget += len(key)
		if len(key) > redisValueLimit || budget > 2<<20 {
			return nil, errors.New("本批键名过大，请输入更精确的键名筛选")
		}
		seen[key] = true
		entries = append(entries, entry{key, pipe.Type(ctx, key), pipe.Do(ctx, "MEMORY", "USAGE", key), pipe.Do(ctx, "PTTL", key)})
	}
	_, _ = pipe.Exec(ctx)

	previews := make([]*redis.Cmd, 0, len(entries))
	for _, e := range entries {
		kind, err := e.kind.Result()
		if err != nil {
			return nil, err
		}
		if kind == "none" {
			continue
		}
		row := newRedisKey(e.name, kind)
		row.Size, row.TTL = redisMetadata(e.size), redisMetadata(e.ttl)
		var preview *redis.Cmd
		if kind == "string" {
			preview = pipe.Do(ctx, "GETRANGE", e.name, 0, 95)
		} else if command := redisCollectCommand(kind); command != "" {
			preview = pipe.Do(ctx, command, e.name)
		}
		result.Keys = append(result.Keys, row)
		previews = append(previews, preview)
	}
	_, _ = pipe.Exec(ctx)
	for i, cmd := range previews {
		if cmd == nil {
			continue
		}
		row := &result.Keys[i]
		if row.Type == "string" {
			if v, err := cmd.Text(); err == nil {
				full := len(v) < 96
				if !full {
					for cut := len(v); cut > len(v)-utf8.UTFMax; cut-- {
						if utf8.ValidString(v[:cut]) {
							v = v[:cut]
							break
						}
					}
				}
				preview, enc := redisText(v, false)
				if enc == "hex" {
					preview = "HEX " + preview
				}
				if !full {
					preview += "…"
				}
				row.Preview = preview
			}
		} else if n, err := cmd.Int64(); err == nil {
			row.Preview = strconv.FormatInt(n, 10) + " 项"
		}
	}
	return result, nil
}

type redisValueReader interface {
	Type(context.Context, string) *redis.StatusCmd
	StrLen(context.Context, string) *redis.IntCmd
	GetRange(context.Context, string, int64, int64) *redis.StringCmd
	MemoryUsage(context.Context, string, ...int) *redis.IntCmd
	LRange(context.Context, string, int64, int64) *redis.StringSliceCmd
	HGetAll(context.Context, string) *redis.MapStringStringCmd
	SMembers(context.Context, string) *redis.StringSliceCmd
	ZRangeWithScores(context.Context, string, int64, int64) *redis.ZSliceCmd
	XRangeN(context.Context, string, string, string, int64) *redis.XMessageSliceCmd
}

func redisReadValue(ctx context.Context, client redisValueReader, key string) (*RedisDetail, error) {
	kind, err := client.Type(ctx, key).Result()
	if err != nil {
		return nil, err
	}
	if kind == "none" {
		return nil, errors.New("键已不存在，请刷新列表")
	}
	detail := &RedisDetail{Key: newRedisKey(key, kind), Encoding: "text"}
	if kind == "string" {
		size, err := client.StrLen(ctx, key).Result()
		if err != nil {
			return nil, err
		}
		value, err := client.GetRange(ctx, key, 0, redisValueLimit).Result()
		if err != nil {
			return nil, err
		}
		if size > redisValueLimit || len(value) > redisValueLimit {
			detail.Value, detail.Encoding = redisText(value[:min(len(value), redisValueLimit)], true)
			detail.Note = "值超过 64 KiB，当前显示只读预览。"
			return detail, nil
		}
		detail.Value, detail.Encoding = redisText(value, true)
		detail.Version = redisVersion(kind, detail.Encoding, detail.Value)
		return detail, nil
	}

	if redisCollectCommand(kind) == "" {
		detail.Note = "此 Redis 类型支持重命名，值可通过原生命令查看。"
		return detail, nil
	}
	size, err := client.MemoryUsage(ctx, key).Result()
	if err != nil || size > redisValueLimit*4 {
		detail.Note = "此集合较大或服务器未提供内存用量，请在查询中用原生命令分批查看。"
		return detail, nil
	}
	var value any
	var count int
	switch kind {
	case "list", "set":
		var members []string
		if kind == "list" {
			members, err = client.LRange(ctx, key, 0, redisCollectionLimit).Result()
		} else {
			members, err = client.SMembers(ctx, key).Result()
			sort.Strings(members)
		}
		count = len(members)
		items := make([]any, 0, min(count, redisCollectionLimit))
		for _, v := range members[:min(count, redisCollectionLimit)] {
			items = append(items, redisKeyArgument(v))
		}
		value = items
	case "hash":
		var fields map[string]string
		fields, err = client.HGetAll(ctx, key).Result()
		count = len(fields)
		names := make([]string, 0, count)
		for field := range fields {
			names = append(names, field)
		}
		sort.Strings(names)
		items := make([]any, 0, min(count, redisCollectionLimit))
		for _, field := range names[:min(count, redisCollectionLimit)] {
			items = append(items, map[string]any{"field": redisKeyArgument(field), "value": redisKeyArgument(fields[field])})
		}
		value = items
	case "zset":
		var members []redis.Z
		members, err = client.ZRangeWithScores(ctx, key, 0, redisCollectionLimit).Result()
		count = len(members)
		items := make([]any, 0, min(count, redisCollectionLimit))
		for _, member := range members[:min(count, redisCollectionLimit)] {
			items = append(items, map[string]any{"value": redisKeyArgument(fmt.Sprint(member.Member)), "score": strconv.FormatFloat(member.Score, 'g', -1, 64)})
		}
		value = items
	case "stream":
		var messages []redis.XMessage
		messages, err = client.XRangeN(ctx, key, "-", "+", redisCollectionLimit).Result()
		value = messages
		detail.Note = "Stream 条目为只读预览，仍可编辑键名。"
	}
	if err != nil {
		return nil, err
	}
	body, err := json.MarshalIndent(value, "", "  ")
	if err != nil {
		return nil, err
	}
	detail.Encoding = "json"
	if len(body) > redisValueLimit {
		detail.Note = "值超过 64 KiB，请在查询中用原生命令分批查看。"
		return detail, nil
	}
	detail.Value = string(body)
	if count > redisCollectionLimit {
		detail.Note = "仅显示前 128 项。请在查询中用原生命令修改较大的集合。"
	}
	if detail.Note == "" && count > 0 {
		detail.Version = redisVersion(kind, detail.Encoding, detail.Value)
	}
	return detail, nil
}

func redisVersion(kind, encoding, value string) string {
	sum := sha256.Sum256([]byte(kind + ":" + encoding + ":" + value))
	return hex.EncodeToString(sum[:])
}

func redisDecode(text, encoding string) (string, error) {
	if encoding == "text" {
		return text, nil
	}
	if encoding == "hex" {
		if b, err := hex.DecodeString(text); err == nil {
			return string(b), nil
		}
	}
	return "", errors.New("请输入有效的十六进制字节")
}

func redisAtom(raw json.RawMessage) (string, error) {
	var text *string
	if err := json.Unmarshal(raw, &text); err == nil && text != nil {
		return *text, nil
	}
	var object map[string]*string
	if err := json.Unmarshal(raw, &object); err == nil && len(object) == 1 {
		if hexValue := object["hex"]; hexValue != nil {
			return redisDecode(*hexValue, "hex")
		}
	}
	return "", errors.New("成员须为 JSON 字符串或带 hex 属性的对象")
}

func redisCollectionArgs(kind, value string) (string, []any, error) {
	var members []json.RawMessage
	if err := json.Unmarshal([]byte(value), &members); err != nil || len(members) == 0 || len(members) > redisCollectionLimit {
		return "", nil, errors.New("集合值须为包含 1 到 128 项的 JSON 数组")
	}
	commands := map[string]string{"list": "RPUSH", "set": "SADD", "hash": "HSET", "zset": "ZADD"}
	command := commands[kind]
	if command == "" {
		return "", nil, errors.New("此 Redis 类型不支持覆盖值")
	}
	args := make([]any, 0, len(members)*2)
	seen := make(map[string]bool)
	for _, raw := range members {
		item := raw
		var first string
		if kind == "hash" || kind == "zset" {
			var fields map[string]json.RawMessage
			if err := json.Unmarshal(raw, &fields); err != nil || len(fields) != 2 {
				return "", nil, errors.New("Hash 需要 field/value，Sorted Set 需要 value/score")
			}
			item = fields["value"]
			if kind == "hash" {
				field, err := redisAtom(fields["field"])
				if err != nil {
					return "", nil, err
				}
				first = field
			} else {
				score, err := redisAtom(fields["score"])
				if err != nil {
					score = string(fields["score"])
				}
				number, err := strconv.ParseFloat(score, 64)
				if err != nil || math.IsNaN(number) {
					return "", nil, errors.New("Sorted Set 的 score 必须是 Redis 支持的数字")
				}
				first = strconv.FormatFloat(number, 'g', -1, 64)
			}
			args = append(args, first)
		}
		text, err := redisAtom(item)
		if err != nil {
			return "", nil, err
		}
		identity := text
		if kind == "hash" {
			identity = first
		}
		if kind != "list" && seen[identity] {
			return "", nil, errors.New("集合中有重复的字段或成员")
		}
		seen[identity] = true
		args = append(args, text)
	}
	return command, args, nil
}

// The watched key is unchanged when EXEC begins. Copy its remaining expiration
// inside the same script, and only replace the old value after the new one exists.
const redisReplaceValue = `
local ttl = redis.call('PTTL', KEYS[1])
if ttl == -2 then return redis.error_reply('key expired') end
if ARGV[1] == 'SET' then
  if ttl == -1 then return redis.call('SET', KEYS[1], ARGV[2]) end
  return redis.call('SET', KEYS[1], ARGV[2], 'PX', math.max(1, ttl))
end
if redis.call('EXISTS', KEYS[2]) ~= 0 then return redis.error_reply('temporary key already exists') end
local result = redis.pcall(ARGV[1], KEYS[2], unpack(ARGV, 2))
if type(result) == 'table' and result.err then return result end
if ttl >= 0 then
  result = redis.pcall('PEXPIRE', KEYS[2], math.max(1, ttl))
  if type(result) == 'table' and result.err then redis.pcall('DEL', KEYS[2]); return result end
end
result = redis.pcall('RENAME', KEYS[2], KEYS[1])
if type(result) == 'table' and result.err then redis.pcall('DEL', KEYS[2]) end
return result
`

func redisSaveValue(ctx context.Context, client *redis.Client, key string, request RedisRequest) error {
	if len(request.Value) > 2*redisValueLimit || request.Version == "" {
		return errors.New("值过大或缺少原始版本，请刷新后重试")
	}
	err := client.Watch(ctx, func(tx *redis.Tx) error {
		detail, err := redisReadValue(ctx, tx, key)
		if err != nil {
			return err
		}
		if detail.Version != request.Version || detail.Encoding != request.Encoding {
			return errors.New("键值已变化，请重新读取后再修改")
		}
		var args []any
		keys := []string{key}
		if detail.Key.Type == "string" {
			value, err := redisDecode(request.Value, request.Encoding)
			if err != nil {
				return err
			}
			if len(value) > redisValueLimit {
				return errors.New("值不能超过 64 KiB")
			}
			args = []any{"SET", value}
		} else {
			if len(request.Value) > redisValueLimit {
				return errors.New("JSON 不能超过 64 KiB")
			}
			command, members, err := redisCollectionArgs(detail.Key.Type, request.Value)
			if err != nil {
				return err
			}
			args = append([]any{command}, members...)
			var random [16]byte
			if _, err = rand.Read(random[:]); err != nil {
				return err
			}
			keys = append(keys, "__bajiudb_edit_"+hex.EncodeToString(random[:]))
		}
		_, err = tx.TxPipelined(ctx, func(pipe redis.Pipeliner) error {
			pipe.Eval(ctx, redisReplaceValue, keys, args...)
			return nil
		})
		return err
	}, key)
	if errors.Is(err, redis.TxFailedErr) {
		return errors.New("保存期间键已变化，请重新读取")
	}
	return err
}

func (d *redisDatabase) browseRedis(ctx context.Context, database string, request AdminRequest) (*RedisResult, error) {
	r := request.Redis
	if r == nil {
		return nil, errors.New("缺少 Redis 操作参数")
	}
	client, err := d.forDB(database)
	if err != nil {
		return nil, err
	}
	defer client.Close()
	if request.Operation == "redis-list" {
		if len(r.Search) > 4096 {
			return nil, errors.New("筛选内容不能超过 4 KiB")
		}
		return redisListKeys(ctx, client, *r)
	}
	if len(r.Key) > 2*redisValueLimit {
		return nil, errors.New("键名过长")
	}
	key, err := redisDecode(r.Key, "hex")
	if err != nil {
		return nil, err
	}
	switch request.Operation {
	case "redis-read":
		detail, err := redisReadValue(ctx, client, key)
		if err != nil {
			return nil, err
		}
		detail.Key.Size = redisMetadata(client.Do(ctx, "MEMORY", "USAGE", key))
		detail.Key.TTL = redisMetadata(client.Do(ctx, "PTTL", key))
		return &RedisResult{Detail: detail}, nil
	case "redis-rename":
		if len(r.Name) > 2*redisValueLimit {
			return nil, errors.New("键名过长")
		}
		name, err := redisDecode(r.Name, r.Encoding)
		if err != nil {
			return nil, err
		}
		if len(name) > redisValueLimit || name == key {
			return nil, errors.New("请输入不同的键名，且长度不能超过 64 KiB")
		}
		renamed, err := client.RenameNX(ctx, key, name).Result()
		if err != nil {
			return nil, err
		}
		if !renamed {
			return nil, errors.New("目标键名已存在，请换一个名称")
		}
		newKey := newRedisKey(name, "")
		return &RedisResult{Renamed: &newKey}, nil
	case "redis-save":
		if err := redisSaveValue(ctx, client, key, *r); err != nil {
			return nil, err
		}
		return &RedisResult{Saved: true}, nil
	default:
		return nil, errors.New("Redis 键操作无效")
	}
}
