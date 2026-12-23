"""Emit only fixed event names, times, counts and statuses. Do not export raw logs."""
import datetime as dt
import json
from pathlib import Path
import re
import sys

APPIUM = [
    (r'\[HTTP\] --> POST /session ', 'start'),
    ('WDA session startup took', 'wda'),
    ('Remote Debugger version', 'debugger'),
    ('Failed to get Web Inspector socket', 'no_socket'),
    ('Connecting to remote debugger .*through unix domain socket', 'unix'),
    ('Connecting to remote debugger .*through TCP', 'tcp'),
    ('Debugger socket connected', 'connected'),
    ('Sending connection key request', 'send_key'),
    ('Waiting up to [0-9]+ms for applications to be reported', 'wait'),
    (r'Received connected applications list:\s*$', 'empty_list'),
    (r'Received connected applications list:\s*\S', 'populated_list'),
    ('Notified that new application .* has connected', 'app_connected'),
    ('disconnected. Removing from app dictionary', 'app_disconnected'),
    ('Timed out waiting for applications to be reported', 'wait_expired'),
    ('did not report any active web applications', 'empty_at_return'),
    ('No applications currently connected', 'empty_at_selection'),
    ('not connectable yet', 'no_page_yet'),
    ('Picking webview', 'picked'),
    ('did not return any connected web applications', 'no_apps'),
    ('The remote debugger returned [0-9]+ web application', 'no_matching_page'),
    (r'\[HTTP\] <-- POST /session 2\d\d ', 'opened'),
    (r'\[HTTP\] <-- POST /session [45]\d\d ', 'failed'),
]
NATIVE = [
    (r'Launched \(Simulator\)', 'launch'),
    ('Simulator: created _RWITCPServer', 'listening'),
    ('Simulator: Received Client Connection', 'received'),
    ('Received Pending Client Connection', 'pending'),
    (r'Application Connected: .*com\.apple\.mobilesafari', 'safari'),
    ('Finalized Client Connection', 'finalized'),
    ('Shutting Down, last client disconnected', 'shutdown'),
]


def collect(root):
    def lines(name):
        if (root / name).is_file():
            with (root / name).open(errors='replace') as source:
                yield from source

    timeline = []
    def add(when, tag):
        timeline.append([int(when.timestamp() * 1000), tag])

    in_session = False
    for line in lines('appium.log'):
        if not in_session and '[HTTP] --> POST /session ' not in line:
            continue
        for pattern, tag in APPIUM:
            if re.search(pattern, line):
                try:
                    when = dt.datetime.strptime(line[:23], '%Y-%m-%d %H:%M:%S:%f')
                except ValueError:
                    break
                add(when.replace(tzinfo=dt.timezone.utc), tag)
                in_session = tag not in ('opened', 'failed')
                break
    native = 'prep-log.ndjson' if (root / 'prep-log.ndjson').exists() else 'inspector.ndjson'
    status = 'prep-diagnostics.txt' if native.startswith('prep-') else 'inspector.status'
    complete = any(line.startswith(native + ' ok ') for line in lines(status))
    dropped = 0
    for line in lines(native):
        try:
            entry = json.loads(line)
            if not entry.get('processImagePath', '').endswith('/webinspectord'):
                continue
            for pattern, tag in NATIVE:
                if re.match(pattern, entry.get('eventMessage', '')):
                    add(dt.datetime.strptime(entry['timestamp'], '%Y-%m-%d %H:%M:%S.%f%z'), tag)
                    break
        except (AttributeError, ValueError, KeyError, TypeError):
            dropped += 1
    for line in lines('http.log'):
        m = re.search(r'\[(.*?)\] "GET /page.js HTTP/[^\"]+" 200 ', line)
        if m:
            add(dt.datetime.strptime(m[1], '%d/%b/%Y %H:%M:%S').replace(tzinfo=dt.timezone.utc), 'page_js_second_precision')
    counts = {}
    if (root / 'verdict.json').is_file():
        raw = json.loads((root / 'verdict.json').read_text())['counts']
        counts = {k: int(raw[k]) for k in ['passed','failed','expected failure','inconclusive','driver fault','device offline']}
    return dict(present=root.is_dir(), native_complete=complete, malformed=dropped,
                cache=any('iOS key map loaded from cache' in line for line in lines('phases.log')),
                counts=counts, events=sorted(timeline, key=lambda row: row[0]))


if __name__ == '__main__':
    root = Path(sys.argv[1])
    print(json.dumps([collect(root), collect(root/'cache/out')]))
