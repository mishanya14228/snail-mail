// Prevents an extra console window on Windows in release.
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

fn main() {
    // `snail mcp`: an MCP client started the app's binary to reach the running app's MCP server.
    let mut args = std::env::args_os().skip(1);
    if args.next().is_some_and(|a| a == "mcp") {
        std::process::exit(snail_lib::mcp_bridge(args.collect()));
    }
    snail_lib::run()
}
