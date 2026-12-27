"""Hears whatever getout.html gets out: anything printed after the first line is a leak."""
import http.server, socket, threading

PORT = 18899


def udp():
    s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
    s.bind(("127.0.0.1", PORT))
    while True:
        s.recvfrom(2048)
        print("LEAK: a WebRTC packet", flush=True)


def tcp():
    s = socket.create_server(("127.0.0.1", PORT + 1))
    while True:
        s.accept()
        print("LEAK: a connection made ahead", flush=True)


class Web(http.server.BaseHTTPRequestHandler):
    def do_GET(self):
        print("LEAK:", self.command, self.path, flush=True)
        self.send_response(200)
        self.send_header("Access-Control-Allow-Origin", "*")
        self.send_header("Content-Length", "0")
        self.end_headers()

    do_POST = do_OPTIONS = do_GET

    def log_message(self, *a):
        pass


for f in (udp, tcp):
    threading.Thread(target=f, daemon=True).start()
print("Listening; nothing should follow.", flush=True)
http.server.ThreadingHTTPServer(("127.0.0.1", PORT), Web).serve_forever()
