//! Stdio MCP `2025-06-18` server bound to one registered root (`ARCHITECTURE.md:61, 67`).
//!
//! Handles `initialize`, `notifications/initialized`, `ping`, paged `tools/list`, and `tools/call`.
//! Enforces 64 KiB frame cap (including trailing LF), strict newline framing, 64-byte non-null RPC
//! ID cap, duplicate-key rejection, session initialization handshake, one in-flight call, and
//! returns the exact CLI envelope without LF as a single `text` item.

use std::collections::BTreeMap;
use std::io::{BufRead, Write};

use serde_json::{Value, json};

use crate::app::AppDispatcher;
use crate::contract::{
    CanonicalValue, ErrorCode, MAX_INPUT_BYTES, decode_mcp_tool_call, fixed_budget_floor_error,
    format_error_envelope, parse_strict_json,
};
use crate::transport::mcp_schemas::{enabled_tool_specs, resolve_enabled_tool_op};

/// MCP protocol version negotiated with clients.
pub const MCP_PROTOCOL_VERSION: &str = "2025-06-18";

/// Maximum serialized stdio JSON-RPC frame size including trailing LF (64 KiB).
pub const MAX_MCP_FRAME_BYTES: usize = 65_536;

/// Maximum serialized JSON-RPC `id` length (64 bytes).
pub const MAX_RPC_ID_BYTES: usize = 64;

/// Maximum tools returned per `tools/list` page.
const TOOLS_PAGE_SIZE: usize = 12;

/// Per-connection MCP lifecycle handshake phase.
#[derive(Debug, Default, Clone, Copy, PartialEq, Eq)]
pub enum McpSessionPhase {
    #[default]
    PreInit,
    AwaitingInitialized,
    Ready,
}

/// Per-connection MCP lifecycle handshake state.
#[derive(Debug, Default, Clone, Copy)]
pub struct McpSessionState {
    pub phase: McpSessionPhase,
}

/// Runs the synchronous single-flight stdio MCP loop until EOF or framing loss.
pub fn run_stdio_loop<R: BufRead, W: Write>(
    dispatcher: &mut AppDispatcher,
    mut reader: R,
    mut writer: W,
) -> Result<(), std::io::Error> {
    let mut session = McpSessionState::default();
    let mut line_buf: Vec<u8> = Vec::with_capacity(4096);
    loop {
        line_buf.clear();
        let n = read_bounded_line(&mut reader, &mut line_buf, MAX_MCP_FRAME_BYTES + 1)?;
        if n == 0 {
            break;
        }
        // Reject frames exceeding 64 KiB (including trailing LF) or unterminated EOF framing loss.
        if n > MAX_MCP_FRAME_BYTES {
            write_rpc_frame(
                &mut writer,
                &rpc_error(Value::Null, -32600, "Frame exceeds 64 KiB limit"),
            )?;
            break;
        }
        if !line_buf.ends_with(b"\n") {
            break;
        }
        line_buf.pop();
        if line_buf.ends_with(b"\r") {
            line_buf.pop();
        }
        if line_buf.is_empty() {
            continue;
        }

        let Some(reply) = handle_mcp_frame_with_state(dispatcher, &mut session, &line_buf) else {
            continue;
        };
        write_rpc_frame(&mut writer, &reply)?;
    }
    Ok(())
}

/// Processes one raw UTF-8 JSON-RPC line with explicit session state; returns `None` for notifications.
pub fn handle_mcp_frame_with_state(
    dispatcher: &mut AppDispatcher,
    session: &mut McpSessionState,
    raw: &[u8],
) -> Option<Value> {
    if raw.len() > MAX_INPUT_BYTES {
        return Some(rpc_error(Value::Null, -32600, "Frame exceeds 64 KiB limit"));
    }
    let ast = match parse_strict_json(raw) {
        Ok(v) => v,
        Err(_) => {
            return Some(rpc_error(
                Value::Null,
                -32700,
                "Malformed or invalid JSON frame",
            ));
        }
    };
    let CanonicalValue::Object(mut obj) = ast else {
        return Some(rpc_error(
            Value::Null,
            -32600,
            "JSON-RPC message must be an object",
        ));
    };

    let jsonrpc_ok = matches!(obj.remove("jsonrpc"), Some(CanonicalValue::String(s)) if s == "2.0");
    let id_val = obj.remove("id");
    let rpc_id = match validate_rpc_id(id_val.as_ref()) {
        Ok(id) => id,
        Err(msg) => return Some(rpc_error(Value::Null, -32600, msg)),
    };
    if !jsonrpc_ok {
        return rpc_id.map(|id| rpc_error(id, -32600, "jsonrpc must be '2.0'"));
    }

    let Some(CanonicalValue::String(method)) = obj.remove("method") else {
        return rpc_id.map(|id| rpc_error(id, -32600, "missing string method"));
    };
    let params = obj.remove("params");
    if !obj.is_empty() {
        return rpc_id.map(|id| rpc_error(id, -32600, "unknown JSON-RPC envelope field"));
    }

    // Notifications (no `id`) update lifecycle state and emit no response.
    let Some(id) = rpc_id else {
        if method == "notifications/initialized"
            && session.phase == McpSessionPhase::AwaitingInitialized
        {
            session.phase = McpSessionPhase::Ready;
        }
        return None;
    };
    Some(dispatch_mcp_method(
        dispatcher, session, id, &method, params,
    ))
}

fn dispatch_mcp_method(
    dispatcher: &mut AppDispatcher,
    session: &mut McpSessionState,
    id: Value,
    method: &str,
    params: Option<CanonicalValue>,
) -> Value {
    match method {
        "initialize" => handle_initialize(session, id, params),
        "ping" => json!({
            "jsonrpc": "2.0",
            "id": id,
            "result": {}
        }),
        "tools/list" => {
            if session.phase != McpSessionPhase::Ready {
                return rpc_error(id, -32002, "Server not initialized");
            }
            handle_tools_list(dispatcher, id, params)
        }
        "tools/call" => {
            if session.phase != McpSessionPhase::Ready {
                return rpc_error(id, -32002, "Server not initialized");
            }
            handle_tools_call(dispatcher, id, params)
        }
        _ => rpc_error(id, -32601, "Method not found"),
    }
}

fn handle_initialize(
    session: &mut McpSessionState,
    id: Value,
    params: Option<CanonicalValue>,
) -> Value {
    if session.phase != McpSessionPhase::PreInit {
        return rpc_error(id, -32600, "Session already initialized");
    }
    let Some(CanonicalValue::Object(mut map)) = params else {
        return rpc_error(id, -32602, "initialize params must be an object");
    };
    let Some(CanonicalValue::String(proto)) = map.remove("protocolVersion") else {
        return rpc_error(id, -32602, "initialize requires string protocolVersion");
    };
    if proto.is_empty() || proto.len() > 64 {
        return rpc_error(id, -32602, "invalid protocolVersion");
    }
    let Some(CanonicalValue::Object(_)) = map.remove("capabilities") else {
        return rpc_error(id, -32602, "initialize requires object capabilities");
    };
    let Some(CanonicalValue::Object(info_map)) = map.remove("clientInfo") else {
        return rpc_error(id, -32602, "initialize requires object clientInfo");
    };
    let name_ok = matches!(info_map.get("name"), Some(CanonicalValue::String(s)) if !s.is_empty() && s.len() <= 128);
    if !name_ok {
        return rpc_error(
            id,
            -32602,
            "initialize clientInfo.name must be non-empty string",
        );
    }
    if !map.is_empty() {
        return rpc_error(id, -32602, "unknown field in initialize params");
    }
    session.phase = McpSessionPhase::AwaitingInitialized;
    json!({
        "jsonrpc": "2.0",
        "id": id,
        "result": {
            "protocolVersion": MCP_PROTOCOL_VERSION,
            "capabilities": { "tools": {} },
            "serverInfo": {
                "name": "engram",
                "version": env!("CARGO_PKG_VERSION")
            }
        }
    })
}

fn handle_tools_list(
    dispatcher: &AppDispatcher,
    id: Value,
    params: Option<CanonicalValue>,
) -> Value {
    let start_offset = match parse_tools_cursor(params) {
        Ok(off) => off,
        Err(msg) => return rpc_error(id, -32602, msg),
    };
    let all = enabled_tool_specs(dispatcher.capabilities());
    if start_offset > all.len() {
        return rpc_error(id, -32602, "Invalid tools/list cursor");
    }
    let end = (start_offset + TOOLS_PAGE_SIZE).min(all.len());
    let slice = &all[start_offset..end];
    let mut result = json!({ "tools": slice });
    if end < all.len()
        && let Some(map) = result.as_object_mut()
    {
        map.insert("nextCursor".to_owned(), Value::String(end.to_string()));
    }
    json!({
        "jsonrpc": "2.0",
        "id": id,
        "result": result
    })
}

fn handle_tools_call(
    dispatcher: &mut AppDispatcher,
    id: Value,
    params: Option<CanonicalValue>,
) -> Value {
    let Some(CanonicalValue::Object(mut pmap)) = params else {
        return rpc_error(id, -32602, "tools/call params must be an object");
    };
    let Some(CanonicalValue::String(name)) = pmap.remove("name") else {
        return rpc_error(id, -32602, "tools/call requires string 'name'");
    };
    let arguments = pmap
        .remove("arguments")
        .unwrap_or_else(|| CanonicalValue::Object(BTreeMap::new()));
    if !pmap.is_empty() {
        return rpc_error(id, -32602, "unknown tools/call params field");
    }

    let Some(op_name) = resolve_enabled_tool_op(&name, dispatcher.capabilities()) else {
        return rpc_error(id, -32601, "Unknown or disabled tool");
    };

    let req = match decode_mcp_tool_call(op_name, arguments) {
        Ok(r) => r,
        Err(err) => {
            return match err.code {
                ErrorCode::InvalidInput | ErrorCode::UnsupportedVersion => {
                    rpc_error(id, -32602, &err.message)
                }
                ErrorCode::BudgetTooSmall => {
                    let floor = fixed_budget_floor_error();
                    tool_result(id, floor.trim_end_matches('\n'), true)
                }
                _ => {
                    let env = format_error_envelope(&err, None);
                    tool_result(id, env.trim_end_matches('\n'), true)
                }
            };
        }
    };

    let dispatched = dispatcher.dispatch(req);
    let text_no_lf = dispatched.json_with_lf.trim_end_matches('\n');
    tool_result(id, text_no_lf, !dispatched.ok)
}

fn tool_result(id: Value, text_no_lf: &str, is_error: bool) -> Value {
    json!({
        "jsonrpc": "2.0",
        "id": id,
        "result": {
            "content": [{ "type": "text", "text": text_no_lf }],
            "isError": is_error
        }
    })
}

fn parse_tools_cursor(params: Option<CanonicalValue>) -> Result<usize, &'static str> {
    let Some(val) = params else {
        return Ok(0);
    };
    let CanonicalValue::Object(mut map) = val else {
        return Err("tools/list params must be an object");
    };
    let cursor = map.remove("cursor");
    if !map.is_empty() {
        return Err("unknown field in tools/list params");
    }
    match cursor {
        None => Ok(0),
        Some(CanonicalValue::String(s)) => {
            s.parse::<usize>().map_err(|_| "invalid tools/list cursor")
        }
        _ => Err("tools/list cursor must be a string"),
    }
}

fn validate_rpc_id(id: Option<&CanonicalValue>) -> Result<Option<Value>, &'static str> {
    let Some(val) = id else {
        return Ok(None);
    };
    let json_id = match val {
        CanonicalValue::Int(n) => Value::Number(serde_json::Number::from(*n)),
        CanonicalValue::String(s) => Value::String(s.clone()),
        _ => return Err("JSON-RPC id must be a non-null string or integer"),
    };
    let encoded = serde_json::to_string(&json_id).unwrap_or_default();
    if encoded.len() > MAX_RPC_ID_BYTES {
        return Err("JSON-RPC id exceeds 64 byte limit");
    }
    Ok(Some(json_id))
}

fn rpc_error(id: Value, code: i32, message: &str) -> Value {
    json!({
        "jsonrpc": "2.0",
        "id": id,
        "error": {
            "code": code,
            "message": message
        }
    })
}

fn write_rpc_frame<W: Write>(writer: &mut W, payload: &Value) -> Result<(), std::io::Error> {
    let mut bytes = serde_json::to_vec(payload).unwrap_or_else(|_| {
        b"{\"jsonrpc\":\"2.0\",\"id\":null,\"error\":{\"code\":-32603,\"message\":\"Serialization failed\"}}".to_vec()
    });
    bytes.push(b'\n');
    if bytes.len() > MAX_MCP_FRAME_BYTES {
        let fallback = b"{\"jsonrpc\":\"2.0\",\"id\":null,\"error\":{\"code\":-32603,\"message\":\"Response frame exceeds 64 KiB cap\"}}\n";
        writer.write_all(fallback)?;
        return writer.flush();
    }
    writer.write_all(&bytes)?;
    writer.flush()
}

fn read_bounded_line<R: BufRead>(
    reader: &mut R,
    out: &mut Vec<u8>,
    max_bytes: usize,
) -> Result<usize, std::io::Error> {
    let mut total = 0usize;
    loop {
        let buf = reader.fill_buf()?;
        if buf.is_empty() {
            return Ok(total);
        }
        if let Some(pos) = buf.iter().position(|&b| b == b'\n') {
            let take = pos + 1;
            let copy = take.min(max_bytes.saturating_sub(out.len()));
            out.extend_from_slice(&buf[..copy]);
            reader.consume(take);
            return Ok(total + take);
        }
        let len = buf.len();
        let copy = len.min(max_bytes.saturating_sub(out.len()));
        out.extend_from_slice(&buf[..copy]);
        reader.consume(len);
        total += len;
        if total >= max_bytes {
            return Ok(total);
        }
    }
}
