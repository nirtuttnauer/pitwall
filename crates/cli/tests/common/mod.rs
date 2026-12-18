//! Helpers shared by the CLI's end-to-end tests.
#![allow(dead_code)] // each test binary uses a different part of this module

use std::io::{BufRead, BufReader, Write};
use std::net::TcpListener;

/// The CLI binary the end-to-end tests run.
pub const BIN: &str = env!("CARGO_BIN_EXE_pitwall");

/// Headers GitHub sends with every API answer (the poller reads the rate limit).
const GITHUB: &str = "Content-Type: application/json\r\nX-RateLimit-Remaining: 4999\r\n";

/// One HTTP answer: its status line, extra headers and body.
pub struct Reply {
    pub status: &'static str,
    pub headers: &'static str,
    pub body: Vec<u8>,
}

impl Reply {
    /// A GitHub API answer, JSON with its headers.
    pub fn json(body: impl Into<Vec<u8>>) -> Reply {
        Reply {
            status: "200 OK",
            headers: GITHUB,
            body: body.into(),
        }
    }

    /// GitHub's "no such path", headers and all.
    pub fn json_not_found() -> Reply {
        Reply {
            status: "404 Not Found",
            headers: GITHUB,
            body: Vec::new(),
        }
    }

    /// A plain file download.
    pub fn file(body: impl Into<Vec<u8>>) -> Reply {
        Reply {
            status: "200 OK",
            headers: "",
            body: body.into(),
        }
    }

    pub fn not_found() -> Reply {
        Reply {
            status: "404 Not Found",
            headers: "",
            body: b"{}".to_vec(),
        }
    }
}

/// Serves HTTP on a free local port until the test ends: `reply` gets each request's path
/// (query included) and answers it. Returns the base URL, like "http://127.0.0.1:4321".
pub fn serve(reply: impl Fn(&str) -> Reply + Send + 'static) -> String {
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let base = format!("http://{}", listener.local_addr().unwrap());
    std::thread::spawn(move || {
        for stream in listener.incoming().flatten() {
            let mut reader = BufReader::new(stream.try_clone().unwrap());
            let mut line = String::new();
            if reader.read_line(&mut line).is_err() {
                continue;
            }
            loop {
                let mut h = String::new();
                if reader.read_line(&mut h).unwrap_or(0) == 0 || h == "\r\n" {
                    break;
                }
            }
            let path = line.split_whitespace().nth(1).unwrap_or("");
            let answer = reply(path);
            let mut s = stream;
            let _ = write!(
                s,
                "HTTP/1.1 {}\r\n{}Content-Length: {}\r\nConnection: close\r\n\r\n",
                answer.status,
                answer.headers,
                answer.body.len()
            );
            let _ = s.write_all(&answer.body);
        }
    });
    base
}
