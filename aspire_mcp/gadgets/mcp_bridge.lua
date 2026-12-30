-- VECTRIC LUA SCRIPT
-- Aspire MCP Bridge gadget. Works on Aspire 12.5 (Lua 5.2).
-- Connects to the MCP server on 127.0.0.1 and executes the Lua chunks it receives.
-- Protocol: request "<n>\n" + n bytes of Lua; reply "<OK|ERR> <m>\n" + m bytes.
-- Blocks Aspire's UI while running; the chunk `return "__quit__"` or closing
-- the socket releases it.

g_host = "127.0.0.1"
g_port = 8765

-- Lua 5.2 dropped loadstring; load() accepts strings there.
local compile = rawget(_G, "loadstring") or load

local function run_chunk(code)
   local fn, cerr = compile(code)
   if not fn then return "ERR", tostring(cerr) end
   local ok, res = pcall(fn)
   if not ok then return "ERR", tostring(res) end
   if res == nil then return "OK", "" end
   return "OK", tostring(res)
end

local function serve(conn)
   while true do
      local header = conn:receive("*l")
      if not header then return end
      local n = tonumber(header)
      local code = n and conn:receive(n)
      if not code then return end
      local status, payload = run_chunk(code)
      conn:send(status .. " " .. #payload .. "\n" .. payload)
      if payload == "__quit__" then return end
   end
end

function main(script_path)
   local ok, socket = pcall(require, "socket")
   if not ok then
      DisplayMessageBox("MCP Bridge: require('socket') failed (" .. tostring(_VERSION) .. "):\n" .. tostring(socket))
      return false
   end
   local conn, err
   for attempt = 1, 10 do   -- the listener may still be starting
      conn, err = socket.connect(g_host, g_port)
      if conn then break end
      socket.sleep(1)
   end
   if not conn then
      DisplayMessageBox("MCP Bridge: cannot connect to " .. g_host .. ":" .. g_port .. " (" .. tostring(err) .. ")")
      return false
   end
   conn:settimeout(nil)
   local served, serr = pcall(serve, conn)
   conn:close()
   if not served then
      DisplayMessageBox("MCP Bridge: stopped on an error:\n" .. tostring(serr))
      return false
   end
   return true
end
