#!/usr/bin/env python3
"""Synthetic regression check: python3 scripts/adminbot-sheet-export-test.py"""
import datetime
import importlib.util
import json
import os
from collections import defaultdict
import sqlite3
import tempfile
from pathlib import Path
from zoneinfo import ZoneInfo

spec = importlib.util.spec_from_file_location('exporter', Path(__file__).with_name('adminbot-sheet-export.py'))
exporter = importlib.util.module_from_spec(spec)
spec.loader.exec_module(exporter)
c = sqlite3.connect(':memory:')
for table in ['adminbot_lab_members', 'adminbot_papers']:
    c.execute(f'CREATE TABLE {table}(id TEXT, payload_json TEXT)')
c.execute('INSERT INTO adminbot_lab_members VALUES (?,?)', ('person', json.dumps({'id':'person', 'name':'=IMPORTXML("private")', 'email':'private@example.org', 'notes':'private notes', 'onboarding':{'secret':'private'}})))
c.execute('INSERT INTO adminbot_papers VALUES (?,?)', ('paper', json.dumps({'id':'paper', 'title':'Example', 'authors':['Ada','Grace'], 'artifacts':{'conference':'AACL 2026','overleaf_url':'private-link'}})))
c.commit()
before = c.total_changes
payload = exporter.snapshot(c, '2026-10-01T00:00:00Z')
assert payload['valueInputOption'] == 'RAW'
assert [x['range'] for x in payload['data']] == ["'PeopleList'!A1", "'PaperList'!A1"]
assert payload['data'][0]['values'][1][exporter.ordered_people_columns(exporter.PEOPLE).index('name')] == '=IMPORTXML("private")'
assert payload['data'][0]['values'][1][exporter.ordered_people_columns(exporter.PEOPLE).index('status')] == ''
paper = dict(zip(payload['data'][1]['values'][0], payload['data'][1]['values'][1]))
assert paper['Authors'] == 'Ada, Grace'
assert paper['Venue'] == 'ARR · cycle not recorded' and paper['Venue (as entered)'] == 'AACL 2026'
assert paper['Lead'] == paper['Review link'] == '' and paper['PI review'] == 'Other: no stage recorded'
assert paper['Incomplete'] == 'Status unclassified: no stage recorded'
assert payload['statusCounts'] == {'Other': 1} and payload['linkProblems'] == {}
NOW = exporter.parse_time('2026-10-11T12:00:00Z')
row = exporter.paper_row({'id': 'p', 'title': 'T', 'lead_owner_member_id': 'person', 'next_action': 'Review draft',
    'updated_at': '2026-10-01T00:00:00Z', 'artifacts': {
        'overleaf_edit_url': 'https://www.overleaf.com/project/123', 'arxiv_paper_password': 'NEVER_EXPORT_PAPER_PASSWORD',
        'submission_url': 'https://example.test/paper?id=12', 'arxiv_url': 'https://arxiv.org/abs/1234.5678',
        'blocker_title': 'Awaiting data', 'blocker_note': 'Need updated dataset'}},
    {'person': {'name': 'Ada'}}, [], [], NOW)
assert row['Lead'] == 'Ada' and row['Last updated'] == '2026-09-30 (Wed)'  # 8 PM Toronto the previous day
assert row['Blocker / next step'] == 'Awaiting data\nNeed updated dataset\nReview draft'
# The log wins over the old single keys, and resolved entries stay out of the sheet.
logged = exporter.paper_row({'id': 'q', 'title': 'Q', 'artifacts': {
        'blocker_title': '[Test 1] - Bloker', 'blocker_note': 'blocker reporting test', 'blocker_log': json.dumps([
            {'title': 'Approval for arXiv preprint', 'note': 'Waiting for PI approval', 'at': '2026-10-01T05:06:33Z'},
            {'title': '[Test 1] - Bloker', 'note': 'blocker reporting test', 'resolved_at': '2026-08-18T01:29:06Z'}])}},
    {}, [], [], NOW)
assert logged['Blocker / next step'] == 'Approval for arXiv preprint\nWaiting for PI approval'
assert exporter.paper_row({'id': 'r', 'title': 'R', 'artifacts': {'blocker_title': 'Old', 'blocker_log': json.dumps(
    [{'title': 'Old', 'resolved_at': '2026-08-18T00:00:00Z'}])}}, {}, [], [], NOW)['Blocker / next step'] == ''
assert exporter.open_blockers({'blocker_log': 'not json', 'blocker_title': 'Legacy'}) == [{'title': 'Legacy', 'note': ''}]
assert row['Review link'] == [('Overleaf edit 🔒', 'https://www.overleaf.com/project/123'),
    ('arXiv', 'https://arxiv.org/abs/1234.5678'), ('Submission', 'https://example.test/paper?id=12')]
assert row['Link problems'] == 'Overleaf edit: project link opens only for people invited to the project'
assert 'NEVER_EXPORT' not in json.dumps(row, default=str)
# Overleaf share and read-only links are exported by operator decision; unsafe URLs are still dropped.
for allowed in ['https://www.overleaf.com/read/abc#f7', 'https://www.overleaf.com/3587461615abcdef#d4']:
    assert exporter.safe_link(allowed) == allowed
for unsafe in ['https://example.test/?token=secret', 'javascript:alert(1)', 'http://example.test/x',
               'https://user:password@example.test/paper', 'https://example.test/?X-Amz-Signature=1']:
    assert exporter.safe_link(unsafe) == ''
assert exporter.safe_link('https://www.google.com/url?q=https://arxiv.org/abs/1') == 'https://arxiv.org/abs/1'
ARR_DEADLINES = [{'name': 'ACL 2027 (ARR January submission)', 'conference': 'ACL', 'year': '2027',
                  'type': 'arr_direct_submission', 'at': exporter.aoe('2027-01-04')},
                 {'name': 'ICLR 2027', 'conference': 'ICLR', 'year': '2027', 'type': 'main_conference',
                  'at': exporter.aoe('2026-10-20')}]
submitted_may = [{'slot': 'submission', 'status': 'provided', 'provided_at': '2026-05-26T10:00:00Z'}]
for record, slots_, expected, due in [
    ({'venue': 'ARR Acceptance, Committed to EMNLP Findings'}, [], 'ARR → EMNLP Findings', None),
    ({'venue': 'ARR Acceptance, Committed to EMNLP, EMNLP 2026'}, submitted_may, 'ARR · May 2026 → EMNLP 2026', None),
    ({'venue': 'ARR Acceptance, Committed to EMNLP, EMNLP 2026'},
     [{'slot': 'submission', 'status': 'provided', 'provided_at': '2026-08-20T10:00:00Z'}], 'ARR → EMNLP 2026', None),
    ({'venue': 'ARR', 'venue_decision': 'accept', 'accepted_venue': 'ACL 2026'},
     [{'slot': 'submission', 'status': 'provided', 'provided_at': '2026-08-20T10:00:00Z'}], 'ARR → ACL 2026', None),
    ({'venue': 'EMNLP 2026', 'venue_decision': 'accept', 'accepted_venue': 'EMNLP', 'accepted_year': 2026,
      'artifacts': {'publication_track': 'findings'}}, [], 'ARR → EMNLP 2026 Findings', None),
    ({'venue': 'NAACL 2027 (main)', 'current_step': 'overleaf_writing'}, [], 'ARR · Oct 2026', 'ARR Oct 2026'),
    ({'venue': 'EACL 2027 (main)', 'current_step': 'overleaf_writing'}, [],
     'ARR · Oct 2026', 'ARR Oct 2026'),
    ({'venue': 'ARR October 2026', 'current_step': 'brainstorming_docs'}, [], 'ARR · Oct 2026', 'ARR Oct 2026'),
    ({'venue': 'Findings of ACL', 'current_step': 'arxiv_polish'}, [], 'ARR · cycle not recorded', None),
    ({'venue': 'ACL 2027', 'current_step': 'arxiv_polish'}, submitted_may, 'ARR · May 2026', None),
    ({'venue': 'iclr 2027', 'current_step': 'overleaf_writing'}, [], 'ICLR 2027', 'ICLR 2027'),
    ({'venue': 'NeurIPS 2026 (workshop)', 'current_step': 'poster_making'}, [], 'NeurIPS 2026 (workshop)', None),
    ({'venue': ''}, [], '', None)]:
    text, deadline = exporter.venue_info(record, slots_, ARR_DEADLINES, NOW)
    assert text == expected, (record, text)
    assert (deadline or {}).get('name') == due, (record, deadline)
# A cycle published later in the database is picked up without a code change.
later = exporter.venue_info({'venue': 'ACL 2027', 'current_step': 'overleaf_writing'}, [], ARR_DEADLINES,
                            exporter.parse_time('2026-10-14T00:00:00Z'))
assert later[0] == 'ARR · Jan 2027' and later[1]['name'] == 'ARR Jan 2027'
assert 'private@example.org' not in json.dumps(payload)
assert 'private notes' not in json.dumps(payload)
assert 'private-link' not in json.dumps(payload)
assert c.total_changes == before
print('PASS: allowlist, missing status, venue fallback, RAW formula safety, read-only snapshot')

headers = ['name', 'id', 'notes', 'member_type', 'join_date', 'status', 'other']
expected = ['name', 'status', 'member_type', 'join_date', 'id', 'notes', 'other']
assert exporter.ordered_people_columns(headers) == expected
requests = exporter.people_layout_requests(headers, 123)
for request in requests[:-1]:
    move = request['moveDimension']
    headers.insert(move['destinationIndex'], headers.pop(move['source']['startIndex']))
assert headers == expected
assert len(exporter.people_layout_requests(expected, 123)) == 1
assert requests[-1]['updateSheetProperties']['properties']['gridProperties'] == {'frozenRowCount': 1, 'frozenColumnCount': 1}
print('PASS: requested column order, remaining-column preservation, repeat-safe moves, 1x1 freeze')

full = [['name', 'id', 'status', 'calendar_group', 'extra'], ['=SUM(1)', 'p1', 'active', 'lab'], ['Person 2', 'p2']]
ordered = exporter.order_people_values(full)
assert ordered[0] == ['name', 'status', 'calendar_group', 'id', 'extra']
assert ordered[1] == ['=SUM(1)', 'active', 'lab', 'p1', '']
assert ordered[2] == ['Person 2', '', '', 'p2', '']
assert exporter.order_people_values(ordered) == ordered
assert exporter.snapshot(c, '', full)['data'][0]['values'] == ordered
for invalid in [[], [['name']], [['id', 'id']], [['id'], ['p', 'extra']]]:
    try:
        exporter.order_people_values(invalid)
    except ValueError:
        pass
    else:
        raise AssertionError('Invalid export accepted')
print('PASS: full export preservation, sparse rows, header validation, exact tab names')

# PeopleList order: active members first, then joined month (earliest first); undated rows end
# their group by record age, never by name.
assert [exporter.normalized_join_date(v) for v in ('Jan-25', '25-Sep', 'Sept 2024', 'June 2025', '2025', '206-09', '')] == \
    ['2025-01', '2025-09', '2024-09', '2025-06', '2025', '', '']
people = [
    {'id': 'f', 'name': 'Zed', 'created_at': '2026-07-02', 'member_type': 'full'},
    {'id': 'e', 'name': 'Amy', 'created_at': '2026-09-01'},
    {'id': 'g', 'name': 'Bo', 'created_at': '2026-07-20', 'member_type': 'full', 'status': 'alumni'},
    {'id': 'd', 'name': 'Ann', 'joined_month': '2026-01', 'member_type': 'coauthor-major'},
    {'id': 'c', 'name': 'Al', 'joined_month': 'Jan-25', 'member_type': 'full, alumni'},
    {'id': 'b', 'name': 'Cy', 'joined_month': '2025-01', 'member_type': 'acquaintance'},
    {'id': 'a', 'name': 'Di', 'joined_month': 'Sept 2024', 'member_type': 'full'},
]
assert [exporter.people_active(r) for r in people] == [1, 0, 0, 1, 0, 0, 1]
assert [r['id'] for r in sorted(people, key=exporter.people_sort_key)] == list('adfcbge')
print('PASS: PeopleList sorts active first, then joined month, undated rows by record age')

# Direct database export must include new members and aggregate only explicit IDs.
c.execute('INSERT INTO adminbot_lab_members VALUES (?,?)', ('new', json.dumps({
    'id': 'new', 'name': 'New person', 'joined_month': '2026-09', 'annotation_languages': 'English, Hindi',
    'one_on_one_folder_url': 'https://drive.google.com/drive/folders/synthetic-folder-id-123456789',
    'avatar_url': 'data:image/png;base64,' + 'x' * 50000,
    'onboarding': {'steps': [{'id': 'a'}, {'id': 'b'}], 'completed': [{'id': 'a'}],
                   'remaining': [{'id': 'b'}], 'current_step': {'id': 'b'}}})))
c.execute('UPDATE adminbot_papers SET payload_json=?', (json.dumps({
    'id': 'paper', 'title': '=IMPORTXML("private")',
    'author_links': [{'member_id': 'new'}, {'member_id': 'new'}],
    'submitted_by_member_id': 'new'}),))
c.execute('CREATE TABLE adminbot_member_credentials(member_id, email, claimed_at, updated_at, password_scrypt)')
c.execute('INSERT INTO adminbot_member_credentials VALUES (?,?,?,?,?)', ('new', 'new@example.test', '2026-09-01', '2026-09-02', 'NEVER_EXPORT_PASSWORD'))
c.execute('CREATE TABLE adminbot_sessions(member_id, expires_at, revoked_at, token_hash)')
c.executemany('INSERT INTO adminbot_sessions VALUES (?,?,?,?)', [
    ('new', '2026-10-02T00:00:00Z', None, 'NEVER_EXPORT_TOKEN'),
    ('new', '2026-09-01T00:00:00Z', None, 'EXPIRED_TOKEN'),
    ('new', '2026-10-02T00:00:00Z', '2026-09-30', 'REVOKED_TOKEN')])
c.execute('CREATE TABLE adminbot_member_notifications(member_id, created_at, read_at, kind)')
c.executemany('INSERT INTO adminbot_member_notifications VALUES (?,?,?,?)', [
    ('new', '2026-09-29', None, 'paper'), ('new', '2026-09-30', '2026-09-30', 'meeting')])
c.commit()
before = c.total_changes
direct = exporter.snapshot(c, '2026-10-01T00:00:00Z', full_people=True)
columns = direct['data'][0]['values'][0]
rows = [dict(zip(columns, row)) for row in direct['data'][0]['values'][1:]]
new = next(row for row in rows if row['id'] == 'new')
assert len(columns) == len(set(columns)) == len(exporter.PEOPLE_COLUMNS)
# The 1:1 Drive folder is exported on request (2026-11-26); the folders keep their own Drive sharing.
assert "one_on_one_folder_url" in columns
assert columns[:2] == ['name', 'one_on_one_folder_url']
assert {"preferred_name", "birthday"} <= set(columns) and "slack_active" not in columns
assert columns[:len(exporter.PEOPLE_PRIORITY)] == list(exporter.PEOPLE_PRIORITY)
assert len(rows) == 2
assert new['join_date'] == '2026-09' and new['join_date_basis'] == 'joined_month'
assert new['annotation_languages'] == 'English, Hindi'
assert exporter.people_section('annotation_languages') == 'Research'
assert new['onboarding_completed_count'] == '1' and new['onboarding_current_step'] == 'b'
assert new['papers_authored_count'] == '1' and new['papers_submitted_count'] == '1'
assert new['active_sessions'] == '1'
assert new['avatar_url'] == '[Embedded profile image omitted: exceeds Google Sheets cell limit]'
assert new['notifications_total'] == '2' and new['notifications_unread'] == '1'
assert new['slack_messages_7d'] == '' and new['password_resets'] == ''
assert 'NEVER_EXPORT' not in json.dumps(direct)
assert c.total_changes == before
assert direct['data'][1]['values'][1][0] == '=IMPORTXML("private")'
print('PASS: direct database roster, all approved columns, explicit-ID aggregates, missing-value semantics, auth-secret exclusion')

refresh_spec = importlib.util.spec_from_file_location('refresh', Path(__file__).with_name('adminbot-sheet-refresh.py'))
refresh = importlib.util.module_from_spec(refresh_spec)
refresh_spec.loader.exec_module(refresh)
with tempfile.TemporaryDirectory() as tmp:
    db = Path(tmp) / 'adminbot.sqlite'
    db.touch()
    now = datetime.datetime(2026, 12, 12, tzinfo=datetime.timezone.utc)
    os.utime(db, (now.timestamp(), now.timestamp()))
    refresh.require_fresh_database(db, now)
    old = (now - datetime.timedelta(days=15)).timestamp()
    os.utime(db, (old, old))
    try:
        refresh.require_fresh_database(db, now)
        raise AssertionError('stale database accepted for sheet publication')
    except refresh.StaleDatabaseError:
        pass
    wal = Path(str(db) + '-wal')
    wal.touch()
    os.utime(wal, (now.timestamp(), now.timestamp()))
    refresh.require_fresh_database(db, now)
    os.utime(wal, (old, old))
    try:
        refresh.require_fresh_database(db, now)
        raise AssertionError('stale WAL accepted for sheet publication')
    except refresh.StaleDatabaseError:
        pass
print('PASS: stale database export stops before any Google write')
# The shared PeopleList drops the 1:1 folders (2026-12-04); only the private workbook gets every column.
full = direct
direct = refresh.shared_batch(full)
assert 'one_on_one_folder_url' not in direct['data'][0]['values'][0]
assert direct['data'][0]['values'][0] == refresh.people_headers()
assert full['data'][0]['values'][0] == refresh.people_headers(private=True)
assert len(direct['data'][0]['values']) == len(full['data'][0]['values'])
assert direct['data'][1] is full['data'][1]
assert 'synthetic-folder-id' not in json.dumps(direct)
properties = {title: {'sheetId': sid, 'gridProperties': {'rowCount': 1000, 'columnCount': 400}}
              for title, sid in [('PeopleList', 1), ('PaperList', 2)]}
requests = refresh.refresh_requests(direct, properties)
assert 'synthetic-folder-id' not in json.dumps(requests)
# A full PeopleList is refused for the shared workbook, and the private run takes PeopleList alone.
for wrong in ({'data': full['data']}, {'data': direct['data'][1:]}):
    try:
        refresh.refresh_requests(wrong, properties)
        raise AssertionError('shared refresh accepted a full or partial export')
    except ValueError:
        pass
try:
    refresh.refresh_requests(full, {'PeopleList': properties['PeopleList']}, private=True)
    raise AssertionError('private refresh accepted PaperList')
except ValueError:
    pass
private_requests = refresh.refresh_requests({'data': [full['data'][0]]}, {'PeopleList': properties['PeopleList']}, private=True)
assert any(r.get('updateDimensionProperties', {}).get('range', {}).get('startIndex') == 1
           and r['updateDimensionProperties']['properties'].get('hiddenByUser') is False
           for r in private_requests)
assert refresh.open_permissions([{'type': 'user'}, {'type': 'anyone', 'role': 'reader'}, {'type': 'domain'}]) == [
    {'type': 'anyone', 'role': 'reader'}, {'type': 'domain'}]
assert refresh.open_permissions([{'type': 'user'}, {'type': 'group'}]) == []
clears = [r['repeatCell'] for r in requests if r.get('repeatCell', {}).get('fields', '').startswith('userEnteredValue')]
# Stale headers right of a narrower PeopleList are blanked, nothing inside the table.
stale_headers = [c for c in clears if c['range'].get('endRowIndex') == 1]
people_width = len(next(i for i in direct['data'] if 'PeopleList' in i['range'])['values'][0])
assert [c['range'] for c in stale_headers] == [{'sheetId': 1, 'startRowIndex': 0, 'endRowIndex': 1, 'startColumnIndex': people_width}]
clears = [c for c in clears if c not in stale_headers]
assert len(clears) == 2
# A tab exactly as wide as the export has no stale headers; a range starting past the grid is rejected by Sheets.
exact = {**properties, 'PeopleList': {'sheetId': 1, 'gridProperties': {'rowCount': 1000, 'columnCount': people_width}}}
assert not [r for r in refresh.refresh_requests(direct, exact)
            if r.get('repeatCell', {}).get('range', {}).get('startColumnIndex') == people_width]
assert {r['range']['sheetId'] for r in clears} == {1, 2}
assert len([r for r in requests if 'addTable' in r]) == 2
assert [r['range']['startRowIndex'] for r in clears] == [1, 0]
assert clears[1]['fields'] == 'userEnteredValue,userEnteredFormat'
assert len([r for r in requests if 'addFilterView' in r]) == 14
paper_table = [r['addTable']['table'] for r in requests if 'addTable' in r and r['addTable']['table']['name'] == 'PaperList'][0]
dropdowns = {c['columnName'] for c in paper_table['columnProperties'] if c['columnType'] == 'DROPDOWN'}
assert dropdowns <= set(refresh.PAPER_DROPDOWNS), dropdowns
full_view = next(r['addFilterView']['filter'] for r in requests
                 if r.get('addFilterView', {}).get('filter', {}).get('title') == 'Full members')
people_headers = direct['data'][0]['values'][0]
assert full_view['criteria'] == {str(people_headers.index('member_type')): {'condition': {
    'type': 'TEXT_CONTAINS', 'values': [{'userEnteredValue': 'full'}]}}}
assert people_headers[0] == 'name'
# Written headers are labels; the table names its columns by them too, so every label must be unique.
people_table = next(r['addTable']['table'] for r in requests if r.get('addTable', {}).get('table', {}).get('name') == 'PeopleList')
written = [c['columnName'] for c in people_table['columnProperties']]
assert written[0] == 'Name' and written[people_headers.index('whatsapp')] == 'WhatsApp'
assert len(written) == len(set(written)) == len(people_headers)
assert refresh.sheet_values('PeopleList', direct['data'][0]['values'])[0] == written
full_people = full['data'][0]['values']
folder_index = full_people[0].index('one_on_one_folder_url')
display_rows = refresh.sheet_values('PeopleList', full_people)
assert display_rows[1][folder_index] == 'Open folder'
assert full_people[1][folder_index] == 'https://drive.google.com/drive/folders/synthetic-folder-id-123456789'
folder_links = [r['updateCells'] for r in private_requests if r.get('updateCells', {}).get('range', {}).get('startColumnIndex') == folder_index
                and r['updateCells'].get('fields') == 'textFormatRuns']
assert folder_links[0]['rows'][0]['values'][0]['textFormatRuns'][0]['format']['link']['uri'] == full_people[1][folder_index]
assert direct['data'][0]['values'][0] == people_headers  # the batch keeps field names
assert refresh.whatsapp_link('+1 (416) 555-0100') == 'https://wa.me/14165550100'
assert refresh.whatsapp_link('ask me') is None and refresh.whatsapp_link('4165550100') is None
# No number, or one nobody can dial, reads as a plain state in the sheet, never as a broken number.
assert exporter.whatsapp_cell(None) == exporter.whatsapp_cell('  ') == 'Not entered in AdminBot'
assert exporter.whatsapp_cell('+1 11111') == exporter.whatsapp_cell('-7687') == 'Invalid number'
assert exporter.whatsapp_cell('650 555 0100') == 'Invalid number'
assert exporter.whatsapp_cell('"+41 790000000"') == '+41 790000000'
assert exporter.whatsapp_cell('0049 151 0000000') == '+49 151 0000000'
assert exporter.whatsapp_cell('+91 +91 9000000000') == '+91 9000000000'
assert exporter.whatsapp_cell('+1 64700000') == 'Invalid number'  # +1 needs ten digits after the code
assert exporter.whatsapp_cell('+82 010 3000 0000') == '+82 10 3000 0000' and exporter.whatsapp_cell('+39 06 0000 0000') == '+39 06 0000 0000'
assert exporter.email_cell('Mon, Thu, Fri') == 'Invalid email: Mon, Thu, Fri' and exporter.email_cell('') == ''
assert exporter.email_cell('a@x.ca / b@y.com') == 'a@x.ca, b@y.com'
assert exporter.timezone_cell('Asia/Calcutta') == 'Asia/Kolkata' and exporter.timezone_cell('Toronto, ON') == 'America/Toronto'
assert exporter.timezone_cell('Europe/Zurich') == 'Europe/Zurich' and exporter.timezone_cell('Mars') == 'Invalid time zone: Mars'
assert exporter.people_cell({'whatsapp': ''}, 'whatsapp') == 'Not entered in AdminBot'
assert exporter.people_cell({'name': 'Synthetic Person'}, 'name') == 'Synthetic Person'
assert refresh.whatsapp_link('Invalid number') is None and refresh.whatsapp_link('Not entered in AdminBot') is None
assert refresh.people_link('email', 'a@b.org.') is None and refresh.people_link('personal_website', 'https://x.org/a b') is None
assert refresh.people_link('personal_website', 'https://x.org/p?q=1') == 'https://x.org/p?q=1'
assert refresh.people_link('email', 'a@b.org') == 'mailto:a@b.org'
assert refresh.people_link('linkedin_url', 'https://linkedin.com/in/x') == 'https://linkedin.com/in/x'
assert refresh.people_link('linkedin_url', 'see https://x y') is None and refresh.people_link('notes', 'https://x') is None
assert refresh.people_link('openreview_id', '~A_B1') == 'https://openreview.net/profile?id=~A_B1'
assert {exporter.people_section(f) for f in exporter.PEOPLE_PRIORITY} <= set(refresh.PEOPLE_SECTION_COLOURS)
assert exporter.people_section('notes') == exporter.PEOPLE_RECORDS_SECTION
# Search joins name, ids and authored papers; secondary columns sit behind one collapsed group per tab.
assert 'New person' in new['search'] and 'new' in new['search'].split(' | ')
groups = [r for r in requests if 'addDimensionGroup' in r]
assert [g['addDimensionGroup']['range']['sheetId'] for g in groups] == [1, 2]
shared_core = len([f for f in exporter.PEOPLE_PRIORITY if f not in refresh.PRIVATE_PEOPLE_FIELDS])
assert groups[0]['addDimensionGroup']['range']['startIndex'] == shared_core
assert groups[1]['addDimensionGroup']['range'] == {'sheetId': 2, 'dimension': 'COLUMNS',
    'startIndex': len(refresh.PAPER_CORE), 'endIndex': len(exporter.PAPERS)}
assert sum('updateDimensionGroup' in r for r in requests) == 2
existing = {**properties, 'PeopleList': {**properties['PeopleList'], 'columnGroups': [
    {'range': {'sheetId': 1, 'dimension': 'COLUMNS', 'startIndex': shared_core,
               'endIndex': len(people_headers)}, 'depth': 1, 'collapsed': False}]}}
again = refresh.refresh_requests(direct, existing)
assert sum('addDimensionGroup' in r for r in again) == 1  # people group kept, expanded state untouched
stale = {**properties, 'PaperList': {**properties['PaperList'], 'columnGroups': [
    {'range': {'sheetId': 2, 'dimension': 'COLUMNS', 'startIndex': 3, 'endIndex': 9}, 'depth': 1}]}}
regrouped = refresh.refresh_requests(direct, stale)
assert any(r.get('deleteDimensionGroup', {}).get('range', {}).get('startIndex') == 3 for r in regrouped)
print('PASS: name-first people, labelled sections, clickable contacts, search column, Full members view, collapsible secondary columns')
incomplete_view = next(r['addFilterView']['filter'] for r in requests
                       if r.get('addFilterView', {}).get('filter', {}).get('title') == 'Incomplete')
assert incomplete_view['criteria'] == {str(exporter.PAPERS.index('Incomplete')): {'condition': {'type': 'NOT_BLANK'}}}
note = next(r['updateCells'] for r in requests if r.get('updateCells', {}).get('fields') == 'note')
assert note['range']['startColumnIndex'] == exporter.PAPERS.index('PI review') and note['range']['endRowIndex'] == 1
assert note['rows'][0]['values'][0]['note'].startswith('Papers by PI review status')
stage_view = next(r['addFilterView']['filter'] for r in requests
                  if r.get('addFilterView', {}).get('filter', {}).get('title') == 'By stage')
assert stage_view['sortSpecs'][0]['dimensionIndex'] == exporter.PAPERS.index('Stage')
assert exporter.PAPERS[:7] == ('Paper', 'Urgency', 'Review link', 'Authors', 'Review for', 'Due (Toronto)', 'PI review')
queue = next(r['addFilterView']['filter'] for r in requests
             if r.get('addFilterView', {}).get('filter', {}).get('title') == 'PI review queue')
assert queue['criteria'] == {str(exporter.PAPERS.index('PI review')): {'condition': {
    'type': 'TEXT_EQ', 'values': [{'userEnteredValue': 'Needs PI review'}]}}} and 'sortSpecs' not in queue
assert stage_view['range']['endColumnIndex'] == len(exporter.PAPERS)
properties['PeopleList']['filterViews'] = [{'title': 'PeopleList sort and filter', 'filterViewId': 42}]
resized = refresh.refresh_requests(direct, properties)
updated_view = next(r['updateFilterView'] for r in resized if 'updateFilterView' in r)
assert updated_view['fields'] == 'range' and updated_view['filter']['filterViewId'] == 42
assert updated_view['filter']['range']['endRowIndex'] == len(direct['data'][0]['values'])
properties['PaperList']['bandedRanges'] = [{'bandedRangeId': 123}]
restyled = refresh.refresh_requests(direct, properties)
assert not any('addBanding' in r for r in restyled)
assert next(r['deleteBanding']['bandedRangeId'] for r in restyled if 'deleteBanding' in r) == 123
properties['PaperList']['tables'] = [{'name': 'PaperList', 'tableId': 'paper-table'}]
converted = refresh.refresh_requests(direct, properties)
updated_table = next(r['updateTable']['table'] for r in converted if 'updateTable' in r)
assert updated_table['tableId'] == 'paper-table'
assert updated_table['range']['endRowIndex'] == len(direct['data'][1]['values'])
assert updated_table['columnProperties'][exporter.PAPERS.index('Stage')]['columnType'] == 'TEXT'  # No stage supplied in this synthetic row.
assert not any('deleteBanding' in r for r in converted)
paper_views = [r['addFilterView']['filter'] for r in converted if 'tableId' in r.get('addFilterView', {}).get('filter', {})]
assert [v['title'] for v in paper_views] == ['PaperList sort and filter', 'PI review queue', 'Incomplete', 'By PI review status', 'By review type', 'By conference', 'By venue', 'By stage', 'Blocked']
assert all(v['tableId'] == 'paper-table' and 'range' not in v for v in paper_views)
properties['PaperList']['filterViews'] = [{'title': 'By stage', 'filterViewId': 43, 'tableId': 'paper-table'},
                                         {'title': 'Awaiting PI approval', 'filterViewId': 44, 'tableId': 'paper-table'},
                                         {'title': 'By paper state', 'filterViewId': 45, 'tableId': 'paper-table'}]
migrated = refresh.refresh_requests(direct, properties)
assert {r['deleteFilterView']['filterId'] for r in migrated if 'deleteFilterView' in r} >= {44, 45}
stage_update = next(r['updateFilterView'] for r in migrated
                    if r.get('updateFilterView', {}).get('filter', {}).get('filterViewId') == 43)
assert stage_update['fields'] == 'range,namedRangeId,tableId,sortSpecs'
assert stage_update['filter']['tableId'] == 'paper-table' and 'range' not in stage_update['filter']
assert {'deleteFilterView': {'filterId': 44}} in migrated  # obsolete view from the old layout
properties['PaperList']['filterViews'][0].pop('tableId')
recreated = refresh.refresh_requests(direct, properties)
assert {'deleteFilterView': {'filterId': 43}} in recreated
assert any(r.get('addFilterView', {}).get('filter', {}).get('title') == 'By stage' for r in recreated)
# Only PaperList wipes formats; PeopleList keeps hand formatting and gets targeted styling only.
assert all(r.get('repeatCell', {}).get('range', {}).get('sheetId') == 2 for r in restyled
           if r.get('repeatCell', {}).get('fields', '') == 'userEnteredValue,userEnteredFormat')
assert all(r['repeatCell']['fields'].startswith('userEnteredFormat.') for r in restyled
           if r.get('repeatCell', {}).get('range', {}).get('sheetId') == 1 and 'userEnteredFormat' in r['repeatCell']['fields']
           and r['repeatCell']['range'] not in [c['range'] for c in stale_headers])
paper_write = next(r['updateCells'] for r in requests if 'updateCells' in r and r['updateCells']['range']['sheetId'] == 2)
assert paper_write['rows'][1]['values'][0] == {'userEnteredValue': {'stringValue': '=IMPORTXML("private")'}}
invalid = json.loads(json.dumps(direct))
invalid['data'][0]['values'].append(invalid['data'][0]['values'][1])
try:
    refresh.refresh_requests(invalid, properties)
except ValueError:
    pass
else:
    raise AssertionError('Duplicate member accepted for publication')
print('PASS: atomic two-tab replacement, stale-row clearing, formula safety and duplicate rejection')

# One PI review queue: feedback requests (ARR / arXiv / other) and author sign-off, all in one column.
def slot(name, status='provided', at='2026-10-05T12:00:00Z', **extra):
    return {'slot': name, 'status': status, 'provided_at': at, 'provided_by_member_id': 'person',
            # link=/invalid= describe the slot itself; anything else (url, reason, deadlines) is the request payload.
            'invalid_reason': extra.pop('invalid', None), 'url': extra.pop('link', None),
            'value_text': json.dumps(extra) if extra else None}
members = {'person': {'name': 'Ada'}}
arr = exporter.paper_row({'id': 'a', 'title': 'A', 'venue': 'ACL 2027', 'current_step': 'submission'}, members,
    [slot('feedback_arr', url='https://www.overleaf.com/read/xyz', reason='Please check the intro',
          hard_deadline='2026-10-13T12:00:00Z')], [], NOW)
assert arr['PI review'] == 'Needs PI review' and arr['Review for'] == 'ARR feedback'
assert arr['Urgency'] == '🔴 Due in 2 days' and arr['Due (Toronto)'] == '2026-10-13 08:00 (Tue)'
assert arr['Review link'] == [('Sent for review', 'https://www.overleaf.com/read/xyz')] and arr['Requested by'] == 'Ada'
assert arr['Request note'] == '[ARR feedback] Please check the intro', arr['Request note']
# The request's link is a known link: it keeps its real name, and edit + share + view all show once each.
edit, share, view = ('https://www.overleaf.com/project/abc', 'https://www.overleaf.com/123tok',
                     'https://www.overleaf.com/read/xyz')
same = exporter.paper_row({'id': 'e', 'title': 'E', 'venue': 'ACL 2027', 'current_step': 'overleaf_writing'}, members,
    [slot('feedback_arr', url=edit), slot('overleaf_edit', link=edit), slot('overleaf_share', link=share),
     slot('overleaf_view', link=view)], [], NOW)
assert same['Review link'] == [('Overleaf edit 🔒', edit), ('Overleaf share', share), ('Overleaf view', view)], same['Review link']
assert same['Link problems'] == ''  # the share and view links beside it open without an invitation
assert arr['Venue'] == 'ARR · Oct 2026', arr['Venue']
ack = exporter.paper_row({'id': 'b', 'title': 'B'}, members, [slot('authors_ack', at='2026-09-20T12:00:00Z'),
    slot('drive_pdf_arxiv', 'invalid', invalid='that is not a URL', link='someone@example.test')], [], NOW)
# An invalid Drive PDF is not on file, so the package never reached My Desk: not waiting on her.
assert ack['PI review'] != 'Needs PI review' and ack['Urgency'] == '', ack['PI review']
assert ack['Link problems'] == 'PDF: that is not a URL' and ack['Review link'] == []
pdf = 'https://drive.google.com/file/d/abc/view'
gate = exporter.paper_row({'id': 'b2', 'title': 'B2'}, members, [slot('authors_ack', at='2026-09-20T12:00:00Z'),
    slot('drive_pdf_arxiv', link=pdf)], [], NOW)
assert gate['PI review'] == 'Needs PI review' and gate['Review for'] == 'Publication approval'
assert gate['Urgency'] == '🟠 Waiting 21 days', gate['Urgency']
# The website's queue leaves out an authors' sign-off without the PDF, and one on a rejected or finished paper.
for record, slots in (({'id': 'b3', 'title': 'B3'}, [slot('authors_ack')]),
                      ({'id': 'b4', 'title': 'B4', 'venue_decision': 'reject'}, [slot('authors_ack'), slot('drive_pdf_arxiv', link=pdf)]),
                      ({'id': 'b5', 'title': 'B5', 'artifacts': {'completed_at': '2026-10-01T00:00:00Z'}},
                       [slot('authors_ack'), slot('drive_pdf_arxiv', link=pdf)])):
    row = exporter.paper_row(record, members, slots, [], NOW)
    assert row['PI review'] != 'Needs PI review' and row['Review for'] != 'Publication approval', (record['id'], row['PI review'])
done = exporter.paper_row({'id': 'c', 'title': 'C'}, members, [slot('feedback_arxiv', at='2026-10-01T00:00:00Z'),
    slot('pi_approval', at='2026-10-02T00:00:00Z')], [], NOW)
assert done['PI review'] == 'Approved Thu Oct 1, 2026' and done['Urgency'] == '' and done['Review for'] == 'arXiv feedback'
again = exporter.paper_row({'id': 'd', 'title': 'D'}, members, [slot('feedback_other', at='2026-10-03T00:00:00Z'),
    slot('pi_approval', at='2026-10-02T00:00:00Z')], [], NOW)
assert again['PI review'] == 'Needs PI review' and again['Review for'] == 'Other feedback'
# Feedback the PI marked reviewed leaves her queue: the ball is in the authors' court until they ask again.
sent = exporter.paper_row({'id': 'f', 'title': 'F', 'current_step': 'overleaf_writing'}, members,
    [slot('feedback_arxiv', at='2026-10-03T00:00:00Z', reviewed=True)], [], NOW)
assert sent['PI review'] == 'Feedback given, author revising' and sent['Urgency'] == '', sent['PI review']
assert sent['Review for'] == 'arXiv feedback' and sent['Requested by'] == ''
# The authors queue the next round (a fresh request on another slot): back in the PI's queue.
requeued = exporter.paper_row({'id': 'g', 'title': 'G', 'current_step': 'overleaf_writing'}, members,
    [slot('feedback_arr', at='2026-10-01T00:00:00Z', reviewed=True), slot('authors_ack', at='2026-10-04T00:00:00Z'),
     slot('drive_pdf_arxiv', link=pdf)], [], NOW)
assert requeued['PI review'] == 'Needs PI review' and requeued['Review for'] == 'Publication approval'
# Approval recorded after the reviewed round still reads as approved.
approved = exporter.paper_row({'id': 'h', 'title': 'H'}, members,
    [slot('feedback_arxiv', at='2026-10-01T00:00:00Z', reviewed=True), slot('pi_approval', at='2026-10-02T00:00:00Z')],
    [], NOW)
assert approved['PI review'].startswith('Approved '), approved['PI review']
# Row-29 regression: share link stored in an invalid overleaf_edit slot and a /read/ view link both appear.
moral = exporter.paper_row({'id': 'e', 'title': 'E'}, members, [
    slot('overleaf_edit', 'invalid', invalid='the link must be a /project/ URL', link='https://www.overleaf.com/358abc#d4'),
    slot('overleaf_view', link='https://www.overleaf.com/read/hq#f7')], [], NOW)
assert moral['Review link'] == [('Overleaf edit', 'https://www.overleaf.com/358abc#d4'),
                                ('Overleaf view', 'https://www.overleaf.com/read/hq#f7')]
assert moral['Link problems'] == ''
deadline = []
pre = exporter.paper_row({'id': 'f', 'title': 'F', 'venue': 'NAACL 2027', 'current_step': 'overleaf_writing'},
                         members, [], deadline, NOW)
assert pre['Urgency'] == ''  # no review requested, so a venue deadline alone is not urgent
assert pre['Venue deadline (Toronto)'] == '2026-10-13 07:59 (Tue) · ARR Oct 2026'
post = exporter.paper_row({'id': 'g', 'title': 'G', 'venue': 'NAACL 2027', 'current_step': 'poster_making'},
                          members, [], deadline, NOW)
assert post['Urgency'] == '' and post['Venue deadline (Toronto)'] == ''
order = sorted([post, pre, done, ack, arr], key=lambda r: r['_sort'])
# Pending PI reviews lead; then a venue deadline within APPROACHING_DAYS, nearest first; then the rest.
assert [r['ID'] for r in order] == ['a', 'f', 'b', 'c', 'g'], [r['ID'] for r in order]
# ARR feedback with no date of its own inherits the ARR cycle deadline and outranks an older arXiv request.
arr_nodate = exporter.paper_row({'id': 'h', 'title': 'H', 'venue': 'NAACL 2027', 'current_step': 'overleaf_writing'},
                                members, [slot('feedback_arr', at='2026-10-10T00:00:00Z')], [], NOW)
arxiv_old = exporter.paper_row({'id': 'i', 'title': 'I'}, members, [slot('feedback_arxiv', at='2026-09-01T00:00:00Z')], [], NOW)
assert arr_nodate['Urgency'] == '🔴 ARR deadline in 2 days' and arxiv_old['Urgency'] == '🟠 Waiting 40 days'
assert sorted([arxiv_old, arr_nodate], key=lambda r: r['_sort'])[0]['ID'] == 'h'
both = exporter.paper_row({'id': 'j', 'title': 'J', 'venue': 'NAACL 2027', 'current_step': 'overleaf_writing'}, members,
                          [slot('feedback_arxiv', at='2026-10-09T00:00:00Z'), slot('feedback_arr', at='2026-10-10T00:00:00Z')], [], NOW)
assert both['Review for'] == 'ARR feedback, arXiv feedback' and both['Urgency'].startswith('🔴')
for r in (arr_nodate, arxiv_old, both):
    r.pop('_sort')
# Hard vs soft deadlines: hard is coloured and can go ⛔; soft alone is thin (◌) and ranks lower; both shows the soft as a note.
hard_late = exporter.paper_row({'id': 'k', 'title': 'K'}, members, [slot('feedback_other', soft_deadline='2026-10-08T16:00:00Z',
                                                                         hard_deadline='2026-10-09T16:00:00Z')], [], NOW)
assert hard_late['Urgency'] == '⛔ Hard deadline overdue by 2 days', hard_late['Urgency']
soft_only = exporter.paper_row({'id': 'l', 'title': 'L'}, members, [slot('feedback_other', soft_deadline='2026-10-13T16:00:00Z')], [], NOW)
assert soft_only['Urgency'] == '◌ Soft target in 2 days' and soft_only['Due (Toronto)'] == 'Soft target 2026-10-13 12:00 (Tue)'
soft_late = exporter.paper_row({'id': 'm', 'title': 'M'}, members, [slot('feedback_other', soft_deadline='2026-10-09T16:00:00Z')], [], NOW)
assert soft_late['Urgency'] == '◌ Soft target passed 2 days ago'
two = exporter.paper_row({'id': 'n', 'title': 'N'}, members, [slot('feedback_arxiv', soft_deadline='2026-10-12T16:00:00Z',
                                                                   hard_deadline='2026-10-20T16:00:00Z')], [], NOW)
assert two['Urgency'] == '🟡 Due in 9 days · soft target tomorrow', two['Urgency']
assert two['Due (Toronto)'] == '2026-10-20 12:00 (Tue) (soft target 2026-10-12 12:00 (Mon))'
ranked = sorted([soft_only, hard_late, two, soft_late], key=lambda r: r['_sort'])
assert [r['ID'] for r in ranked] == ['k', 'n', 'l', 'm'], [r['ID'] for r in ranked]
# arXiv feedback with no dates gets a review window before it counts as waiting.
arxiv_new = exporter.paper_row({'id': 'o', 'title': 'O'}, members, [slot('feedback_arxiv', at='2026-10-09T00:00:00Z')], [], NOW)
assert arxiv_new['Urgency'] == '◌ In 7-day review window: day 3', arxiv_new['Urgency']
assert sorted([arxiv_new, gate], key=lambda r: r['_sort'])[0]['ID'] == 'b2'
# Venue deadlines by milestone: an abstract is a soft early deadline, submission is hard, notification is ignored.
def venue_d(day, milestone, label):
    return {'name': 'ICLR 2027', 'conference': 'ICLR', 'year': '2027', 'type': 'main_conference', 'milestone': milestone,
            'label': label, 'at': datetime.datetime.fromisoformat(day + 'T23:59').replace(tzinfo=ZoneInfo('Etc/GMT+12'))}
iclr = [venue_d('2026-10-13', 'abstract', 'Abstract'), venue_d('2026-10-20', 'submission', 'Paper submission'),
        venue_d('2026-10-12', 'notification_by', 'Notify authors by'), venue_d('2027-03-01', 'camera_ready', 'Camera-ready')]
early = exporter.paper_row({'id': 'q', 'title': 'Q', 'venue': 'ICLR 2027', 'current_step': 'overleaf_writing'}, members, [], iclr, NOW)
assert early['Urgency'] == '', early['Urgency']  # venue dates stay in their own column
assert early['Venue deadline (Toronto)'] == ('2026-10-14 07:59 (Wed) · ICLR 2027 (Abstract)\n'
                                              '2026-10-21 07:59 (Wed) · ICLR 2027'), early['Venue deadline (Toronto)']
missed = exporter.paper_row({'id': 'r', 'title': 'R', 'venue': 'ICLR 2027', 'current_step': 'submission'}, members, [],
                            [venue_d('2026-10-05', 'submission', 'Paper submission')], NOW)
assert missed['Urgency'] == '', missed['Urgency']
camera = exporter.paper_row({'id': 's', 'title': 'S', 'venue': 'ICLR 2027', 'current_step': 'poster_making', 'venue_decision': 'accept',
                             'accepted_venue': 'ICLR', 'accepted_year': 2027}, members,
                            [slot('feedback_camera_ready', at='2026-10-10T00:00:00Z')], iclr, NOW)
assert camera['Urgency'] == '🟢 Camera-ready in 142 days', camera['Urgency']
assert camera['Venue deadline (Toronto)'] == '2027-03-02 06:59 (Tue) · ICLR 2027 (Camera-ready)'
for r in (hard_late, soft_only, soft_late, two, arxiv_new, early, missed, camera):
    r.pop('_sort')
# Restricted Overleaf links: a read link that no longer opens is flagged and locked; an open one is not.
read_ok, read_off = 'https://www.overleaf.com/read/okok', 'https://www.overleaf.com/read/offoff'
locked = exporter.paper_row({'id': 't', 'title': 'T'}, members, [slot('overleaf_view', link=read_off)], [], NOW,
                            {read_off: 'restricted', read_ok: 'open'})
assert locked['Review link'] == [('Overleaf view 🔒', read_off)]
assert locked['Link problems'] == 'Overleaf view: read link does not open (link sharing is off or the link was reset)'
opened = exporter.paper_row({'id': 'u', 'title': 'U'}, members, [slot('overleaf_view', link=read_ok)], [], NOW, {read_ok: 'open'})
assert opened['Review link'] == [('Overleaf view', read_ok)] and opened['Link problems'] == ''
for r in (locked, opened):
    r.pop('_sort')
assert [exporter.overleaf_kind(u) for u in ('https://www.overleaf.com/project/64ab', 'https://www.overleaf.com/read/ab12#x',
        'https://www.overleaf.com/3587461615abcdef', 'https://example.test/read/ab',
        'https://www.overleaf.com/project/64ab/share#' + 'e9' * 20, 'https://www.overleaf.com/project/64ab/share')] == [
    'project', 'read', 'edit', None, 'edit', 'project']
import tempfile
with tempfile.TemporaryDirectory() as folder:
    cache = Path(folder) / 'cache.json'
    asked = []
    probe = lambda url: asked.append(url) or ('restricted' if 'off' in url else None if 'down' in url else 'open')
    links_ = [read_ok, read_off, 'https://www.overleaf.com/read/down', 'https://www.overleaf.com/project/x']
    assert exporter.overleaf_access(links_, cache, NOW, probe) == {read_ok: 'open', read_off: 'restricted'}
    assert 'okok' not in cache.read_text() and 'offoff' not in cache.read_text()  # only URL hashes on disk
    assert exporter.overleaf_access(links_, cache, NOW + datetime.timedelta(hours=1), probe) == {read_ok: 'open', read_off: 'restricted'}
    assert len(asked) == 4  # cached answers reused; the unanswered link is asked again
    busy = Path(folder) / 'busy.json'
    calls = []
    limited = lambda url: calls.append(url) or 'busy'
    assert exporter.overleaf_access(links_, busy, NOW, limited) == {} and len(calls) == 1  # stops at the first 429
print('PASS: unified PI queue, request deadlines/notes, approval resets, Overleaf share links, venue urgency, sort')
print('PASS: hard/soft/overdue urgency, arXiv review window, venue milestones and camera-ready, restricted Overleaf links')

for r in (arr, ack, done, again, moral, pre, post):
    r.pop('_sort')
c.execute('CREATE TABLE adminbot_paper_slots(paper_id TEXT, slot TEXT, status TEXT, provided_at TEXT, '
          'provided_by_member_id TEXT, invalid_reason TEXT, url TEXT, value_text TEXT)')
c.executemany('INSERT INTO adminbot_paper_slots VALUES (?,?,?,?,?,?,?,?)', [
    ('paper', 'drive_pdf_arxiv', 'provided', '2026-10-01', None, None, 'https://drive.google.com/file/d/pdf/view', None),
    ('paper', 'project_folder', 'provided', '2026-10-01', None, None, 'https://drive.google.com/drive/folders/folder', None),
    ('paper', 'arxiv_paper_password', 'provided', '2026-10-01', None, None, None, 'NEVER_EXPORT_PAPER_PASSWORD'),
    ('paper', 'feedback_arr', 'provided', '2026-10-01', 'new', None, None, json.dumps({'reason': 'check'})),
])
c.commit()
batch = exporter.snapshot(c, '2026-10-11T12:00:00+00:00')
linked = batch['data'][1]['values']
linked_row = dict(zip(linked[0], linked[1]))
link_row = dict(zip(linked[0], batch['paperLinks'][1]))
assert linked_row['Review link'] == 'PDF · Project folder'
assert link_row['Review link'] == [['PDF', 'https://drive.google.com/file/d/pdf/view'],
                                   ['Project folder', 'https://drive.google.com/drive/folders/folder']]
assert link_row['Paper'] == [] and linked_row['PI review'] == 'Needs PI review' and linked_row['Requested by'] == 'New person'
assert 'NEVER_EXPORT' not in json.dumps(batch)
styled = refresh.paper_style_requests(properties['PaperList'], linked, batch['paperLinks'])
link_cells = next(r['updateCells'] for r in styled if r.get('updateCells', {}).get('fields') == 'textFormatRuns')
runs = link_cells['rows'][0]['values'][0]['textFormatRuns']
assert [(r['startIndex'], r['format'].get('link', {}).get('uri')) for r in runs] == [
    (0, link_row['Review link'][0][1]), (3, None), (6, link_row['Review link'][1][1])]
assert linked_row['Review link'][6:] == 'Project folder'
assert refresh.link_runs([], {}) == []
hidden = {r['updateDimensionProperties']['range']['startIndex']: r['updateDimensionProperties']['properties']['hiddenByUser']
          for r in styled if 'hiddenByUser' in r.get('updateDimensionProperties', {}).get('properties', {})}
assert not hidden[exporter.PAPERS.index('Due (Toronto)')]  # core column, shown though empty
assert hidden[exporter.PAPERS.index('Accepted')] and not hidden[exporter.PAPERS.index('All artifact statuses')]
assert hidden[len(exporter.PAPERS)]  # leftover columns from the previous layout
print('PASS: label cells with separate hyperlinks, feedback-only value_text, core columns always visible')
noted = exporter.paper_row({'id': 'uka-clinical-post-training', 'title': 'U'}, members, [], [], NOW)
assert noted['Venue'] == 'Not ARR (per PI, Oct 11 2026)'
real = exporter.paper_row({'id': 'uka-clinical-post-training', 'title': 'U', 'venue': 'ICML 2027'}, members, [], [], NOW)
assert real['Venue'].startswith('ICML'), real['Venue']
print('PASS: sheet-only venue note fills a blank venue, a real AdminBot venue wins')

# OpenReview: forum id in a paper link wins, then title; a later cycle beats an earlier one; scores summarized.
results = [
    {'id': 'mayRun', 'forum': 'mayRun', 'title': 'Entropy Collapse in Agentic Social Media',
     'venue_id': 'aclweb.org/ACL/ARR/2026/May/Submission', 'status': 'rejected'},
    {'id': 'octRun', 'forum': 'octRun', 'title': 'Entropy Collapse in Agentic Social Media',
     'venue_id': 'aclweb.org/ACL/ARR/2026/October/Submission', 'status': 'under_review'},
    {'id': 'emnlp1', 'forum': 'emnlp1', 'review_forum': 'arr1', 'title': 'Other paper', 'venue': 'EMNLP 2026 Findings',
     'status': 'accepted', 'track': 'findings', 'presentation': 'poster',
     'reviews': [{'overall_assessment': 3.0}, {'overall_assessment': 3.5, 'soundness': 4.0}, {'confidence': 4.0}],
     'meta_review': {'overall_assessment': 3.5}},
    {'id': 'iclr1', 'forum': 'iclr1', 'title': 'Oral paper', 'venue': 'ICLR 2026 Oral', 'status': 'accepted',
     'track': 'main', 'presentation': 'oral', 'reviews': [{'rating': 8.0}, {'rating': 6.0}], 'error': 'timeout'},
]
entropy = {'title': 'Entropy collapse in agentic social-media!'}
assert exporter.openreview_match(entropy, [], results)['id'] == 'octRun'
# A link to the first cycle's forum joins that submission to the paper's history; the resubmission is where it stands.
linked = [{'slot': 'submission', 'url': 'https://openreview.net/forum?id=mayRun&noteId=x'}]
assert [e['id'] for e in exporter.openreview_history({'title': 'Renamed since'}, linked, results)] == ['mayRun']
assert exporter.openreview_match(entropy, linked, results)['id'] == 'octRun'
history = exporter.openreview_history(entropy, linked, results)
assert exporter.history_text(history, history[-1]) == '❌ ARR May 2026 → ⏳ ARR October 2026'
assert exporter.openreview_match({'title': 'x', 'artifacts': {'submission_url': 'https://openreview.net/forum?id=arr1'}},
                                 [], results)['id'] == 'emnlp1'
assert exporter.openreview_match({'title': 'Unknown'}, [], results) is None
assert exporter.openreview_text(results[1]) == '⏳ Under review · ARR October 2026'
assert exporter.openreview_text(results[2]) == (
    '✅ Accepted · Findings · Poster · EMNLP 2026 Findings · reviews 3 · 3.5 (avg 3.25) · meta 3.5')
assert exporter.openreview_text(results[3]) == (
    "✅ Accepted · Main · 🎤 Oral · ICLR 2026 Oral · reviews 8 · 6 (avg 7) · (reviews couldn't be read)")
assert exporter.openreview_text({'status': 'under_review', 'venue': 'Submitted to ICLR 2027'}) == '⏳ Under review · ICLR 2027'
assert exporter.openreview_text(None) == ''
assert exporter.venue_from_id('ICLR.cc/2027/Conference/Submission') == 'ICLR 2027'
assert exporter.venue_from_id('NeurIPS.cc/2026/Workshop/LLM_Agents/Submission') == 'NeurIPS 2026 Workshop LLM Agents'
assert exporter.load_openreview_results('/nonexistent/openreview.json') == []
# Fallback from the citation-check table, and the column + Accepted fill through a full snapshot.
connection = sqlite3.connect(':memory:')
connection.executescript('''
CREATE TABLE adminbot_lab_members (id TEXT, payload_json TEXT);
CREATE TABLE adminbot_papers (id TEXT, payload_json TEXT);
CREATE TABLE adminbot_openreview_citation_checks (submission_id TEXT, title TEXT, venue_id TEXT);
INSERT INTO adminbot_openreview_citation_checks VALUES
  ('octRun', 'Entropy Collapse in Agentic Social Media', 'aclweb.org/ACL/ARR/2026/October/Submission'),
  ('old', 'Gone', 'aclweb.org/ACL/ARR/2026/May/Withdrawn_Submission');
''')
connection.execute('INSERT INTO adminbot_papers VALUES (?,?)', ('p1', json.dumps({'id': 'p1', 'title': 'Entropy Collapse in Agentic Social Media'})))
connection.execute('INSERT INTO adminbot_papers VALUES (?,?)', ('p2', json.dumps({'id': 'p2', 'title': 'Oral paper'})))
connection.commit()
fallback = {e['id']: e['status'] for e in exporter.citation_check_results(connection)}
assert fallback == {'octRun': 'under_review', 'old': 'withdrawn'}, fallback
values = exporter.snapshot(connection, NOW.isoformat(), openreview=[results[3]])['data'][1]['values']
header = values[0]
rows = {row[header.index('Paper')]: row for row in values[1:]}
assert rows['Entropy Collapse in Agentic Social Media'][header.index('OpenReview')] == '⏳ Under review · ARR October 2026'
assert rows['Oral paper'][header.index('OpenReview')].startswith('✅ Accepted · Main · 🎤 Oral')
assert rows['Oral paper'][header.index('Accepted')] == 'ICLR 2026 Oral'
print('PASS: OpenReview column matches by forum then title, prefers the latest cycle, fills Accepted, falls back to citation checks')

# ARR feedback: done once the paper sits on the PI's OpenReview in a cycle closing after the request;
# a request whose ARR deadline went by stays listed but drops below live work.
LATER = exporter.parse_time('2026-10-24T12:00:00Z')
oct_submission = [{'id': 'octRun', 'title': 'Entropy', 'venue_id': 'aclweb.org/ACL/ARR/2026/October/Submission',
                   'status': 'under_review'}]
entropy = {'id': 'ent', 'title': 'Entropy', 'venue': 'ARR October 2026', 'current_step': 'submission'}
done = exporter.paper_row(entropy, members, [slot('feedback_arr', at='2026-10-06T12:00:00Z')], [], LATER,
                          openreview=oct_submission)
assert done['PI review'] == 'Submitted on OpenReview' and done['Urgency'] == '', done
assert done['_sort'][4] == 1
# A request for the next cycle, asked after the October one closed, is still open.
resubmit = exporter.paper_row(dict(entropy, venue='ARR January 2027'), members,
                              [slot('feedback_arr', at='2026-10-20T12:00:00Z')], [], LATER, openreview=oct_submission)
assert resubmit['PI review'] == 'Needs PI review' and resubmit['_sort'][5] == 0
# Not on OpenReview, own ARR date gone: listed as past, sorted after live requests.
missed = exporter.paper_row({'id': 'm', 'title': 'M', 'venue': 'ICLR 2027', 'current_step': 'overleaf_writing'}, members,
                            [slot('feedback_arr', hard_deadline='2026-10-13T12:00:00Z')], [], LATER)
assert missed['PI review'] == 'Past deadline' and missed['Urgency'] == '⌛ ARR deadline passed Tue Oct 13, 2026'
# Dateless and the cycle closed since it was asked.
dateless = exporter.paper_row(dict(entropy, title='Other'), members, [slot('feedback_arr', at='2026-10-06T12:00:00Z')],
                              [], LATER)
assert dateless['PI review'] == 'Past deadline', dateless['Urgency']
live = exporter.paper_row({'id': 'l', 'title': 'L', 'venue': 'ICLR 2027', 'current_step': 'overleaf_writing'}, members,
                          [slot('feedback_other', at='2026-10-20T12:00:00Z')], [], LATER)
assert sorted([missed['_sort'], live['_sort']])[0] == live['_sort']
assert exporter.PAPERS.index('Authors') == exporter.PAPERS.index('Review link') + 1
# Papers waiting on the PI lead; below them approaching venue deadlines, grouped by deadline then conference;
# then a deadline beyond the window.
def iclr_paper(pid, steps, deadlines):
    return exporter.paper_row({'id': pid, 'title': pid, 'venue': 'ICLR 2027', 'current_step': 'overleaf_writing'},
                              members, steps, deadlines, NOW)
approved = iclr_paper('approved', [slot('feedback_arxiv', at='2026-10-01T00:00:00Z'), slot('pi_approval', at='2026-10-02T00:00:00Z')], iclr)
plain = iclr_paper('plain', [], iclr)
waiting = exporter.paper_row({'id': 'waiting', 'title': 'W'}, members, [slot('feedback_arxiv', at='2026-09-01T00:00:00Z')], [], NOW)
far_off = iclr_paper('far', [], [venue_d('2027-01-28', 'submission', 'Paper submission')])
assert approved['PI review'].startswith('Approved') and approved['Venue deadline (Toronto)']
assert far_off['Venue deadline (Toronto)'] and not waiting['Venue deadline (Toronto)']
assert [r['ID'] for r in sorted([far_off, waiting, plain, approved], key=lambda r: r['_sort'])] == \
    ['waiting', 'approved', 'plain', 'far'], [r['ID'] for r in sorted([far_off, waiting, plain, approved], key=lambda r: r['_sort'])]
print('PASS: ARR feedback settled by an OpenReview submission, past-deadline ARR requests sink, Authors beside Due')
print('PASS: papers with a venue deadline within 30 days lead the sheet, approved or not, grouped by deadline')

# The PI's OpenReview is the ground truth for decisions.
paper = lambda **extra: dict({'id': 'g', 'title': 'Ground', 'current_step': 'arxiv_polish'}, **extra)
on_or = lambda **extra: [dict({'id': 'g1', 'title': 'Ground'}, **extra)]
findings = exporter.paper_row(paper(venue='ARR May 2026'), members, [], [], LATER, openreview=on_or(
    venue_id='EMNLP/2026/Conference', status='accepted', track='findings', presentation='poster'))
assert findings['Accepted'] == 'EMNLP 2026 · Findings · Poster', findings['Accepted']
assert findings['Venue'].endswith('→ EMNLP 2026 Findings'), findings['Venue']
claimed = exporter.paper_row(paper(venue='ICLR 2026', venue_decision='accept', accepted_venue='ICLR', accepted_year=2026),
                             members, [], [], LATER, openreview=on_or(venue_id='ICLR.cc/2026/Conference/Rejected_Submission',
                                                                      status='rejected'))
assert claimed['Accepted'] == '' and claimed['OpenReview'].startswith('❌ Rejected'), claimed['Accepted']
moved_on = exporter.paper_row(paper(venue='COLM 2027', venue_decision='accept', accepted_venue='COLM', accepted_year=2027),
                              members, [], [], LATER, openreview=on_or(venue_id='ICLR.cc/2026/Conference/Rejected_Submission',
                                                                       status='rejected'))
assert moved_on['Accepted'] == 'COLM 2027', moved_on['Accepted']
waiting = exporter.paper_row(paper(venue='a NeurIPS workshop', current_step='overleaf_writing'), members, [], [], LATER,
                             openreview=on_or(venue_id='ICLR.cc/2027/Conference/Submission', status='under_review'))
assert waiting['Venue'] == 'ICLR 2027' and waiting['Stage'] == '2 · Writing (Overleaf)', waiting
assert exporter.as_on_openreview(paper(), None) == paper()
print("PASS: the PI's OpenReview sets acceptance, track and venue; a later off-OpenReview acceptance survives")

# Submission history from the API sync's entries: a resubmission after a rejection reads as under
# review, a conference acceptance survives a later workshop run, and the order is by submission time.
def submission(id, title, venue_id, status, submitted_at, **extra):
    return {'id': id, 'forum': id, 'title': title, 'venue_id': venue_id, 'status': status,
            'submitted_at': submitted_at, **extra}

api = [
    submission('iclrDebate', 'Debate Paper', 'ICLR.cc/2026/Conference', 'rejected', '2025-09-20T00:00:00+00:00'),
    submission('arrDebate', 'Debate Paper', 'aclweb.org/ACL/ARR/2026/February/Submission', 'under_review',
               '2026-02-10T00:00:00+00:00'),
    submission('emnlpFindings', 'Findings Paper', 'EMNLP/2026/Conference', 'accepted', '2026-06-20T00:00:00+00:00',
               track='findings'),
    submission('realmWorkshop', 'Findings Paper', 'EMNLP/2026/Workshop/REALM', 'accepted', '2026-09-01T00:00:00+00:00',
               venue='REALM workshop @EMNLP 2026'),
]
debate = exporter.openreview_history({'title': 'Debate Paper'}, [], api)
assert [e['id'] for e in debate] == ['iclrDebate', 'arrDebate'], [e['id'] for e in debate]
assert exporter.openreview_best(debate)['id'] == 'arrDebate'
assert exporter.history_text(debate, exporter.openreview_best(debate)).startswith('❌ ICLR 2026 → ⏳ ')
findings = exporter.openreview_history({'title': 'Findings Paper'}, [], api)
assert exporter.openreview_best(findings)['id'] == 'emnlpFindings'
assert exporter.submitted_when({'submitted_at': 'not a time', 'venue_id': 'ICLR.cc/2026/Conference'}) > 0
print("PASS: API-sync submissions give a paper's history in submission order; a workshop run does not replace a conference acceptance")

# An outcome elsewhere leaves an acceptance alone; the same venue's rejection clears it.
workshop = {'title': 'W', 'venue_decision': 'pending', 'accepted_venue': 'REALM workshop @EMNLP 2026', 'accepted_year': 2026}
kept = exporter.as_on_openreview(workshop, {'status': 'under_review', 'venue_id': 'AAAI.org/2027/Conference'})
assert (kept['venue_decision'], kept['accepted_venue'], kept['venue']) == ('pending', 'REALM workshop @EMNLP 2026', 'AAAI 2027')
other = {'title': 'I', 'venue_decision': 'accept', 'accepted_venue': 'IASEAI 2026', 'accepted_year': 2026}
assert exporter.as_on_openreview(other, {'status': 'rejected', 'venue_id': 'ICLR.cc/2026/Conference'})['venue_decision'] == 'accept'
emnlp = {'title': 'E', 'venue_decision': 'accept', 'accepted_venue': 'EMNLP', 'accepted_year': 2026}
cleared = exporter.as_on_openreview(emnlp, {'status': 'desk_rejected', 'venue_id': 'EMNLP/2026/Conference'})
assert (cleared['venue_decision'], cleared['accepted_venue']) == ('reject', None)
print('PASS: OpenReview rejections clear only an acceptance at the same venue; under review elsewhere keeps it')
stale = {'id': 'old', 'title': 'Findings Paper', 'venue_id': 'aclweb.org/ACL/ARR/2026/May/Submission',
         'status': 'under_review', 'source': 'citation_check'}
findings_paper = {'id': 'emnlpFindings', 'forum': 'emnlpFindings', 'review_forum': 'arrFindings',
                  'title': 'Findings Paper (camera ready)', 'titles': ['Findings Paper (camera ready)', 'Findings Paper'],
                  'venue_id': 'EMNLP/2026/Conference', 'arr_venue_id': 'aclweb.org/ACL/ARR/2026/May/Submission',
                  'status': 'accepted', 'track': 'findings', 'presentation': 'oral', 'submitted_at': '2026-06-20T00:00:00+00:00'}
# A retitled paper matches by the title it was submitted under, and outranks a stale citation-check row.
assert exporter.openreview_match({'title': 'Findings Paper'}, [], [stale, findings_paper]) is findings_paper
assert exporter.openreview_text(findings_paper).startswith('✅ Accepted · Findings · 🎤 Oral · EMNLP 2026')
# A commitment counts as the ARR cycle it came from; a later submission wins inside one cycle.
assert exporter.arr_cycle_deadline(findings_paper, {'May 2026': 'may-deadline'}) == 'may-deadline'
assert exporter.venue_from_id('aclweb.org/ACL/2026/Conference') == 'ACL 2026'
acl = dict(findings_paper, id='acl', venue_id='aclweb.org/ACL/2026/Conference', status='rejected',
           submitted_at='2026-02-20T00:00:00+00:00')
assert exporter.openreview_match({'title': 'Findings Paper'}, [], [findings_paper, acl]) is findings_paper
assert exporter.openreview_match({'title': 'Findings Paper'}, [], [acl, findings_paper]) is findings_paper
print('PASS: OpenReview matches retitled papers, follows commitments to their ARR cycle, and outranks citation checks')

# Every paper gets one value from the closed PI review set; anything else is 'Other' and counted.
T = exporter.parse_time('2026-10-24T12:00:00Z')
def status_of(record, slots=(), openreview=(), access=None):
    record = {'id': 'x', 'title': 'Status paper', 'updated_at': '2026-10-20T00:00:00Z', **record}
    return exporter.paper_row(record, {}, list(slots), [], T, access, list(openreview))
ask = {'slot': 'feedback_other', 'status': 'provided', 'provided_at': '2026-10-20T00:00:00Z',
       'value_text': json.dumps({'url': 'https://www.overleaf.com/project/abc'})}
blocked = status_of({'current_step': 'overleaf_writing'}, [ask])
assert blocked['PI review'] == 'Blocked: link access', blocked['PI review']
assert blocked['Incomplete'].startswith('PI cannot open the link sent for review\nFix link: Sent for review'), blocked['Incomplete']
readable = dict(ask, value_text=json.dumps({'url': 'https://docs.google.com/document/d/1'}))
assert status_of({'current_step': 'overleaf_writing'}, [readable])['PI review'] == 'Needs PI review'
for outcome, expected in (('accepted', 'Accepted'), ('rejected', 'Rejected'), ('desk_rejected', 'Rejected'),
                          ('withdrawn', 'Withdrawn'), ('under_review', 'Submitted on OpenReview')):
    got = status_of({'current_step': 'submission'}, [], [{'title': 'Status paper', 'status': outcome}])['PI review']
    assert got == expected, (outcome, got)
# AdminBot alone saying 'accepted' is its own category, never 'Accepted'.
assert status_of({'current_step': 'arxiv_polish', 'venue_decision': 'accept', 'accepted_venue': 'IASEAI 2026'})['PI review'] == 'Accepted elsewhere'
assert status_of({'current_step': 'arxiv_polish'})['PI review'] == 'No PI review needed'
assert status_of({'current_step': 'overleaf_writing'})['PI review'] == 'No PI review needed'
# Hard venue deadline within the review lead time and nothing sent to the PI: the author owes it.
iclr = [{'name': 'ICLR 2027 paper deadline', 'at': exporter.parse_time('2026-11-05T12:00:00Z'), 'venue': 'ICLR', 'year': '2027'}]
lead = exporter.pi_review_status(None, [], None, None, {}, 'overleaf_writing', iclr[0], False, T)
assert lead == 'Waiting on author', lead
far = exporter.pi_review_status(None, [], None, None, {}, 'overleaf_writing',
                                {'at': exporter.parse_time('2027-01-05T12:00:00Z')}, False, T)
assert far == 'No PI review needed'
assert status_of({'current_step': 'teleport'})['PI review'] == 'Other: unknown stage teleport'
stuck = status_of({'current_step': 'overleaf_writing', 'updated_at': '2026-08-01T00:00:00Z'})
assert stuck['Incomplete'] == 'Stuck: no update for 84 days in 2 · Writing (Overleaf)', stuck['Incomplete']
assert all(exporter.status_kind(v) == v for v in exporter.PI_REVIEW_VALUES)
assert exporter.status_kind('Approved Thu Oct 1, 2026') == 'Approved' and exporter.status_kind('Who knows') == 'Other'
# The snapshot carries the counts for the header note and the problems for the AdminBot nudge.
c2 = sqlite3.connect(':memory:')
for table in ['adminbot_lab_members', 'adminbot_papers']:
    c2.execute(f'CREATE TABLE {table}(id TEXT, payload_json TEXT)')
c2.execute('INSERT INTO adminbot_papers VALUES (?,?)', ('lk', json.dumps({'id': 'lk', 'title': 'Locked', 'current_step': 'overleaf_writing',
    'artifacts': {'overleaf_edit_url': 'https://www.overleaf.com/project/0123456789abcdef01234567'}})))
c2.execute('INSERT INTO adminbot_papers VALUES (?,?)', ('ok', json.dumps({'id': 'ok', 'title': 'Fine', 'current_step': 'arxiv_polish'})))
c2.commit()
snap = exporter.snapshot(c2, '2026-10-24T12:00:00Z')
assert snap['statusCounts'] == {'No PI review needed': 2}, snap['statusCounts']
assert snap['linkProblems'] == {'lk': ['Overleaf edit: project link opens only for people invited to the project']}
assert refresh.status_note({'Needs PI review': 2, 'Other': 1}).splitlines() == [
    'Papers by PI review status', 'Needs PI review: 2', 'Other: 1', 'Other = no standard status fits; add a rule in PI_REVIEW_RULES.']
import os, tempfile
with tempfile.TemporaryDirectory() as directory:
    target = Path(directory) / refresh.LINK_PROBLEMS_FILE
    refresh.write_link_problems(target, snap['linkProblems'], '2026-10-24T12:00:00Z')
    assert json.loads(target.read_text()) == {'generated_at': '2026-10-24T12:00:00Z', 'papers': snap['linkProblems']}
    assert oct(os.stat(target).st_mode & 0o777) == '0o640'
print('PASS: closed PI review statuses from OpenReview and deadlines, Other counted, Incomplete reasons, link problems for nudges')

wanted = ['a@x.com', 'b@x.com']
tabs = [{'properties': {'title': 'Mine'}, 'protectedRanges': [
            {'protectedRangeId': 1, 'editors': {'users': ['bot@x.com', 'a@x.com']}},
            {'protectedRangeId': 2, 'warningOnly': True}]},
        {'properties': {'title': 'Owner only'}, 'protectedRanges': [{'protectedRangeId': 3, 'editors': {}}]},
        {'properties': {'title': 'Done'}, 'protectedRanges': [
            {'protectedRangeId': 4, 'editors': {'users': ['bot@x.com', 'A@x.com', 'b@x.com']}}]}]
granted, locked = refresh.editor_requests(tabs, 'bot@x.com', wanted)
assert [r['updateProtectedRange']['protectedRange']['protectedRangeId'] for r in granted] == [1]
assert granted[0]['updateProtectedRange']['protectedRange']['editors']['users'] == ['bot@x.com', 'a@x.com', 'b@x.com']
assert locked == ['Owner only']
print('PASS: approved editors are added to every protection the bot can edit; owner-only tabs are reported')

for typed, expected in [('ARR · May 2026 → EMNLP 2026 Findings', 'EMNLP'), ('ARR · cycle not recorded', 'ARR (conference not set)'),
                        ('NeurIPS', 'NeurIPS'), ('Child Safety in AI Workshop @ NeurIPS 2026', 'NeurIPS'), ('AI4GOOD Workshop 2026', 'Workshop'), ('', 'Not set'),
                        ('ICML 2027, ACL 2027', 'ACL'), ('JMLR (end of September)', 'Journal'), ('EU AI Act', 'Other')]:
    assert exporter.conference(typed) == expected, (typed, exporter.conference(typed))
assert exporter.stamp(exporter.parse_time('2026-10-01T00:30:00Z'), False) == '2026-09-30 (Wed)'
print('PASS: one standard conference per paper and year-first dates that sort as text')

# Renamed, shortened and subtitle-kept titles still find their OpenReview submission; a title
# another paper claims exactly is never taken.
assert exporter.same_title('Fluid Representations in Reasoning Models', 'Fluid Reasoning Representations')
assert exporter.same_title('Do LLMs Rewrite History? Detecting Historical Revisionism in Large Language Models',
                           'Preserving Historical Truth: Detecting Historical Revisionism in Large Language Models')
assert exporter.same_title('Do Models Use What They Write? Causal Computation Graph Recovery for CoT',
                           'Do Models Use What They Write? Causal Computation Graph Recovery for CoT Faithfulness')
assert not exporter.same_title('Linear Probes in Vision', 'Sparse Probes in Language')
fluid = {'id': 'fl', 'forum': 'fl', 'title': 'Fluid Reasoning Representations', 'venue_id': 'EMNLP/2026/Conference',
         'venue': 'EMNLP 2026', 'status': 'accepted', 'track': 'findings', 'source': 'notifications'}
assert exporter.openreview_match({'id': 'fluid', 'title': 'Fluid Representations in Reasoning Models'}, [], [fluid])['id'] == 'fl'
assert exporter.openreview_match({'id': 'fluid', 'title': 'Fluid Representations in Reasoning Models'}, [],
                                 [dict(fluid, papers={'other-paper'})]) is None
print('PASS: renamed and shortened titles match OpenReview unless another paper claims the submission')

# Columns OpenReview fills: Conference, Year, Track, Presentation, Paper state, history, source.
def emnlp(**fields):
    return exporter.paper_row({'id': 'p', 'title': 'Demo Library', 'current_step': 'google_drive_pdf', **fields},
                              members, [], [], NOW, openreview=OPENREVIEW)
OPENREVIEW = [{'id': 'demo', 'forum': 'demo', 'title': 'Demo Library', 'status': 'under_review',
               'venue_id': 'EMNLP/2026/System_Demonstration', 'venue': 'EMNLP 2026 System Demonstration'}]
demo = emnlp(venue='ARR', venue_decision='accept', accepted_venue='EMNLP', accepted_year=2026)
assert (demo['Conference'], demo['Year'], demo['Track'], demo['PI review'], demo['Paper state']) == (
    'EMNLP', '2026', 'Demo', 'Accepted', 'Accepted'), demo
assert demo['Accepted'] == 'EMNLP 2026 System Demonstration', demo['Accepted']
assert emnlp(presentation_type='poster', venue='EMNLP 2026')['Presentation'] == ''
assert 'decision from AdminBot' in demo['OpenReview'] and demo['Source'] == 'OpenReview + AdminBot decision', demo['Source']
# Under review with nothing AdminBot knows: OpenReview still files it, and no PI review was ever asked.
plain = emnlp()
assert (plain['Conference'], plain['Year'], plain['Track'], plain['Paper state'], plain['Source']) == (
    'EMNLP', '2026', 'Demo', 'Under review (no PI review)', 'OpenReview'), plain
# Desk rejected at EMNLP, resubmitted to ARR: AdminBot's EMNLP acceptance is cleared.
OPENREVIEW = [{'id': 'desk', 'forum': 'desk', 'title': 'Demo Library', 'status': 'desk_rejected',
               'venue_id': 'EMNLP/2026/Conference', 'venue': 'EMNLP 2026', 'date': 1791331200000},
              {'id': 'oct', 'forum': 'oct', 'title': 'Demo Library', 'status': 'under_review',
               'venue_id': 'aclweb.org/ACL/ARR/2026/October/Submission', 'date': 1791676800000}]
resub = emnlp(venue='EMNLP 2026', venue_decision='accept', accepted_venue='EMNLP', accepted_year=2026,
              artifacts={'publication_track': 'main'})
assert (resub['Paper state'], resub['Accepted'], resub['Submission history']) == (
    'Resubmitted after rejection', '', '❌ desk EMNLP 2026 → ⏳ ARR October 2026'), resub
# Now at an ARR cycle that names no conference yet: filed as ARR until it commits.
assert (resub['Conference'], resub['Track']) == ('ARR (conference not set)', ''), (resub['Conference'], resub['Track'])
# Before submission AdminBot's stage decides; AdminBot's oral/poster fills Presentation.
OPENREVIEW = []
assert emnlp(current_step='overleaf_writing')['Paper state'] == 'Writing'
assert emnlp(current_step=None)['Paper state'] == 'Not started'
assert emnlp(current_step='arxiv_polish')['Paper state'] == 'arXiv planned'
assert emnlp(artifacts={'arxiv_url': 'https://arxiv.org/abs/2601.00001'})['Paper state'] == 'On arXiv'
assert emnlp()['Paper state'] == 'Unknown'
poster = emnlp(venue_decision='accept', accepted_venue='ICLR', accepted_year=2027, presentation_type='poster')
assert (poster['Conference'], poster['Year'], poster['Track'], poster['Presentation'], poster['Source']) == (
    'ICLR', '2027', 'Main', 'Poster', 'AdminBot'), poster
assert set(exporter.PAPER_STATE_VALUES) >= {emnlp()['Paper state'], demo['Paper state']}
print('PASS: Conference, Year, Track, Presentation and Paper state fill from OpenReview, then AdminBot')

# Recommendation-letter filter reads only submitted requests and explicit letter dates.
letters = sqlite3.connect(':memory:')
letters.execute('CREATE TABLE adminbot_logistics_requests(member_id TEXT, submitted_at TEXT, payload_json TEXT)')
def letter(member, submitted, deadlines=(), status='submitted', kind='recommendation_letters'):
    letters.execute('INSERT INTO adminbot_logistics_requests VALUES (?,?,?)', (member, submitted, json.dumps({
        'kind': kind, 'status': status, 'schools': [{'letter_deadline': date, 'school': 'PRIVATE_SCHOOL'} for date in deadlines],
        'description': 'PRIVATE_LETTER', 'attachments': [{'data_base64': 'PRIVATE_FILE'}]})))
letter('recent', '2026-10-20T00:00:00Z')
letter('boundary', '2026-04-28T04:00:00Z', ['2026-04-28'])
letter('old', '2025-01-01T00:00:00Z', ['2025-02-01'])
letter('future', '2025-01-01T00:00:00Z', ['2028-01-01'])
letter('undated', 'invalid', ['not-a-date'])
letter('partial-dates', '2025-01-01T00:00:00Z', ['2025-02-01', 'invalid'])
letter('withdrawn', '2026-10-20T00:00:00Z', ['2027-01-01'], 'withdrawn')
letter('declined', '2026-10-20T00:00:00Z', ['2027-01-01'], 'declined')
letter('other', '2026-10-20T00:00:00Z', ['2027-01-01'], kind='book_meeting')
letter('mixed', 'invalid', ['invalid'])
letter('mixed', '2026-10-20T00:00:00Z', ['2027-01-01'])
letter('completed', '2026-10-20T00:00:00Z', ['2026-10-25'], 'completed')
before = letters.total_changes
windows = exporter.recommendation_letter_windows(letters, '2026-10-28T12:00:00Z')
assert windows == {'recent': 'Recent request / letter', 'boundary': 'Recent request / letter',
                   'future': 'Upcoming letter', 'undated': 'Unknown date', 'partial-dates': 'Unknown date', 'mixed': 'Upcoming letter',
                   'completed': 'Recent request / letter'}
assert letters.total_changes == before
assert 'PRIVATE' not in json.dumps(windows)
# Calendar months clamp month-end correctly; a Toronto midnight boundary is inclusive.
letter('month-end', '2026-02-28T05:00:00Z', ['2026-02-28'])
assert exporter.recommendation_letter_windows(letters, '2026-08-31T12:00:00Z')['month-end'] == 'Recent request / letter'
assert 'boundary' not in exporter.recommendation_letter_windows(letters, '2026-10-29T12:00:00Z')
member = {'id': 'unrecorded', 'name': 'Synthetic Member'}
values = exporter.full_people_values(letters, [member], [], '2026-10-28T12:00:00Z')
assert values[1][values[0].index('recommendation_letter_window')] == 'No matching request recorded'
missing = exporter.full_people_values(sqlite3.connect(':memory:'), [member], [], '2026-10-28T12:00:00Z')
assert missing[1][missing[0].index('recommendation_letter_window')] == 'Unknown — requests unavailable'
print('PASS: letter window calendar boundaries, future requests, unknown versus absent, settled states, privacy and read-only export')

letters_spec = importlib.util.spec_from_file_location('letters', Path(__file__).with_name('adminbot-letter-export.py'))
letters = importlib.util.module_from_spec(letters_spec)
letters_spec.loader.exec_module(letters)
lc = sqlite3.connect(':memory:')
lc.execute('CREATE TABLE adminbot_logistics_requests(id TEXT, member_id TEXT, submitted_at TEXT, updated_at TEXT, payload_json TEXT)')
def letter_request(rid, name, schools, status='submitted', kind='recommendation_letters', **extra):
    lc.execute('INSERT INTO adminbot_logistics_requests VALUES (?,?,?,?,?)', (rid, 'm-' + rid, '', '', json.dumps(
        {'id': rid, 'kind': kind, 'status': status, 'member_name': name, 'schools': schools, **extra})))
letter_request('late', 'Bea', [{'school': 'Far U', 'letter_deadline': '2026-12-15', 'deadline_timezone': 'AoE', 'letter_status': 'requested'}])
letter_request('soon', 'Ann', [
    {'school': 'Uni A', 'program': 'PhD', 'letter_deadline': '2026-11-01', 'letter_deadline_time': '17:00',
     'deadline_timezone': 'Europe/Zurich', 'letter_status': 'requested', 'program_link': 'https://a.example/phd?token=x'},
    {'school': 'Uni B', 'application_deadline': '2026-11-20', 'letter_status': 'Submitted', 'notes': '=HYPERLINK("x")'},
    {'school': 'Uni C', 'letter_deadline': '2026-11-10', 'deadline_timezone': 'Mars/Base', 'program_link': 'https://c.example'},
    {'school': 'MATS', 'program': 'Winter', 'letter_deadline': '2026-10-30'}],
    cv_overleaf_url='https://www.overleaf.com/project/abc', drive_folder_url='http://insecure.example',
    facts=[{'project': 'Proj X', 'contribution': 'Led the evals'}])
letter_request('mats', 'Max', [{'school': 'MATS', 'letter_deadline': '2026-11-02'}])
letter_request('gone', 'Wes', [{'school': 'Uni W', 'letter_deadline': '2026-11-02'}], status='withdrawn')
letter_request('meet', 'Mia', [{'school': 'Uni M', 'letter_deadline': '2026-11-02'}], kind='book_meeting')
sheet = letters.letter_sheet(lc, '2026-10-29T12:00:00Z')
V, C = sheet['values'], letters.COLUMNS
col = lambda row, name: row[C.index(name)]
assert V[0] == list(C) and all(len(row) == letters.WIDTH for row in V)
assert [r[0] for r in V[1:]] == ['Ann', 'Ann', 'Ann', 'Bea']  # MATS-only, withdrawn, other kinds dropped; earliest student first
assert [col(r, 'School · program') for r in V[1:4]] == ['Uni A · PhD', 'Uni C', 'Uni B']  # open by date, done last; MATS row gone
assert sheet['firsts'] == [1, 4] and sheet['done'] == [3]
assert col(V[1], 'Letter due') == 'Sun 1 Nov, 17:00 Europe/Zurich' and col(V[1], 'Left') == '🟠 3 d left'
assert col(V[1], 'Program') == '' and (1, C.index('Program')) not in sheet['links']  # token-bearing link never exported
assert col(V[2], 'Check') == 'Unknown time zone "Mars/Base": AoE assumed\nLetter status not set'
assert col(V[3], 'Left') == '✅ Done' and col(V[3], 'What the program looks for') == '=HYPERLINK("x")'
assert col(V[3], 'Check') == 'No letter date: application date used\nTime zone not set: AoE assumed'
assert col(V[1], 'CV') == 'Open' and col(V[1], 'Drive') == '⚠ none' and sheet['links'][(1, C.index('CV'))].startswith('https://www.overleaf')
assert col(V[1], 'What to highlight') == '• Proj X: Led the evals' and col(V[2], 'What to highlight') == ''
assert col(V[4], 'What to highlight') == '⚠ No facts yet: ask the student'
assert sheet['counts'] == {'students': 2, 'open_letters': 3, 'due_7_days': 1}
assert letters.countdown(letters.exporter.parse_time('2026-10-28T00:00:00Z'), False, letters.exporter.parse_time('2026-10-29T12:00:00Z')) == '⛔ 1 d overdue'
reqs = letters.sheet_requests(77, {'rowCount': 10, 'columnCount': 20}, sheet)
cells = next(r['updateCells'] for r in reqs if 'updateCells' in r)
assert [[c['userEnteredValue']['stringValue'] for c in row['values']] for row in cells['rows']] == V  # RAW strings only
assert not any(c.get('dataValidation') for row in cells['rows'] for c in row['values'])
assert reqs[-1]['updateDimensionProperties']['range']['startIndex'] == letters.WIDTH  # old wider layout's columns hidden
setup, _ = refresh.letter_tab_requests([], 5, 'bot@x.com', {'bot@x.com', 'pi@x.com'})
assert setup[1]['addProtectedRange']['protectedRange']['editors']['users'] == ['bot@x.com', 'pi@x.com']
tab = {'properties': {'title': letters.TITLE, 'sheetId': 5, 'gridProperties': {}}, 'protectedRanges': [
    {'range': {'sheetId': 5}, 'editors': {'users': ['bot@x.com', 'stranger@x.com']}}]}
try:
    refresh.letter_tab_requests([tab], 5, 'bot@x.com', {'bot@x.com', 'pi@x.com'})
    raise AssertionError('unapproved editor accepted')
except ValueError:
    pass
ok = {'range': {'sheetId': 5}, 'editors': {'users': ['bot@x.com']}}
tabs = [{'properties': {'title': 'People', 'sheetId': 1, 'index': 0}}, {'properties': {'title': 'Other', 'sheetId': 9, 'index': 1}},
        {'properties': {'title': 'Papers', 'sheetId': 2, 'index': 2}},
        {'properties': {'title': letters.TITLE, 'sheetId': 5, 'index': 4, 'gridProperties': {}}, 'protectedRanges': [ok]}]
move, _ = refresh.letter_tab_requests(tabs, 5, 'bot@x.com', {'bot@x.com'}, {1, 2})
assert move == [{'updateSheetProperties': {'properties': {'sheetId': 5, 'index': 3}, 'fields': 'index'}}]  # right after Papers
tabs[3]['properties']['index'] = 3
assert refresh.letter_tab_requests(tabs, 5, 'bot@x.com', {'bot@x.com'}, {1, 2})[0] == []
assert refresh.letter_tab_requests(tabs[:3], 5, 'bot@x.com', {'bot@x.com'}, {1, 2})[0][0]['addSheet']['properties']['index'] == 3
jacob = letters.student_block({'id': 'j', 'member_name': 'J', 'schools': [{'school': 'Fellows', 'application_deadline': '2026-08-28',
    'letter_status': 'requested'}]}, letters.exporter.parse_time('2026-10-29T12:00:00Z'))
assert jacob is None  # application closed with no letter date: dropped
print('PASS: rec-letter list grouped by student, earliest deadline first, MATS/withdrawn excluded, safe links, protected tab')

# Follow order comes from the private config, never the public code: Ann's letters sit right below Bea's on request.
assert letters.FOLLOWS == {}
students = lambda s: list(dict.fromkeys(row[0] for row in s['values'][1:]))  # one entry per student block
assert students(letters.letter_sheet(lc, '2026-10-29T12:00:00Z')) == ['Ann', 'Bea']
assert students(letters.letter_sheet(lc, '2026-10-29T12:00:00Z', {'ann': 'bea'})) == ['Bea', 'Ann']
print('PASS: rec-letter follow order is read from the private destination config')

# One block per student: a second request from the same member merges in, a school sent twice keeps the newer copy.
older = {'id': 'o1', 'kind': 'recommendation_letters', 'status': 'submitted', 'member_id': 'pat', 'member_name': 'Pat',
         'updated_at': '2026-12-01T00:00:00Z', 'facts': [{'project': 'Old', 'contribution': 'x'}],
         'schools': [{'school': 'Uni V', 'program': 'PhD', 'notes': 'old note'}, {'school': 'Uni K', 'program': 'PhD'}]}
newer = dict(older, id='o2', updated_at='2026-12-08T00:00:00Z', facts=[],
             schools=[{'school': 'Uni V ', 'program': 'phd', 'notes': 'new note'}, {'school': 'Uni M', 'letter_status': 'not requested yet'}])
pat = letters.merge_by_student([older, newer])
assert len(pat) == 1 and [x['school'] for x in pat[0]['schools']] == ['Uni V ', 'Uni M', 'Uni K']
assert pat[0]['schools'][0]['notes'] == 'new note' and pat[0]['facts'][0]['project'] == 'Old'
row = letters.student_block(dict(pat[0], schools=[{'school': 'Uni M', 'letter_deadline': '2026-12-20', 'letter_status': 'not requested yet'}]),
                            letters.exporter.parse_time('2026-12-01T00:00:00Z'))['schools'][0]['cells']
assert row[3] == 'Not requested yet', row
print('PASS: rec letters merge every request from one student into one block without repeating a school')

# Peer-reviewed acceptances tab: built from the same snapshot as PaperList, newest year first, one conference together.
acceptances = refresh.acceptances
ac = sqlite3.connect(':memory:')
ac.executescript('CREATE TABLE adminbot_lab_members (id TEXT, payload_json TEXT); CREATE TABLE adminbot_papers (id TEXT, payload_json TEXT);')
accepted_papers = [
    {'id': 'a1', 'title': 'Zeta main', 'authors': ['Ada', 'Grace'], 'venue_decision': 'accept', 'accepted_venue': 'EMNLP',
     'accepted_year': 2026, 'artifacts': {'arxiv_url': 'https://arxiv.org/abs/2601.00001', 'google_drive_pdf_url': 'https://drive.google.com/file/d/x/view'}},
    {'id': 'a2', 'title': 'Alpha findings', 'authors': ['Ada'], 'venue_decision': 'accept', 'accepted_venue': 'EMNLP',
     'accepted_year': 2026, 'artifacts': {'publication_track': 'findings', 'google_drive_pdf_url': 'https://drive.google.com/file/d/y/view'}},
    {'id': 'a3', 'title': 'Beta demo', 'venue_decision': 'accept', 'accepted_venue': 'EMNLP 2026 System Demonstrations', 'accepted_year': 2026},
    {'id': 'a4', 'title': 'Gamma workshop', 'venue_decision': 'accept', 'accepted_venue': 'REALM workshop @EMNLP 2026', 'accepted_year': 2026},
    {'id': 'a5', 'title': 'Old ACL', 'venue_decision': 'accept', 'accepted_venue': 'ACL', 'accepted_year': 2025,
     'artifacts': {'arxiv_url': 'https://arxiv.org/abs/2501.00001?token=leak'}},
    {'id': 'a6', 'title': '=HYPERLINK("x")', 'venue_decision': 'accept', 'accepted_venue': 'IASEAI 2026', 'accepted_year': 2026},
    {'id': 'a7', 'title': 'Aardvark ICLR', 'venue_decision': 'accept', 'accepted_venue': 'ICLR', 'accepted_year': 2026},
    {'id': 'n1', 'title': 'Not accepted', 'venue': 'ICLR 2027', 'venue_decision': 'pending'},
    {'id': 'n2', 'title': 'Rejected', 'venue': 'ACL 2026', 'venue_decision': 'reject'},
]
for p in accepted_papers:
    ac.execute('INSERT INTO adminbot_papers VALUES (?,?)', (p['id'], json.dumps(p)))
ac.commit()
snap = exporter.snapshot(ac, NOW.isoformat())
assert {r[exporter.PAPER_ID] for r in snap['accepted']} == {'a1', 'a2', 'a3', 'a4', 'a5', 'a6', 'a7'}
tab = acceptances.acceptance_sheet(snap['accepted'])
assert tab['values'][0] == ['year', 'paper title', 'conference', 'authors', 'paper_link']
assert [row[:3] for row in tab['values'][1:]] == [
    ['2026', 'Zeta main', 'EMNLP'], ['2026', 'Alpha findings', 'Findings of EMNLP'],
    ['2026', 'Beta demo', 'EMNLP System Demonstrations'], ['2026', 'Gamma workshop', 'REALM workshop @EMNLP'],
    ['2026', '=HYPERLINK("x")', 'IASEAI'], ['2026', 'Aardvark ICLR', 'ICLR'], ['2025', 'Old ACL', 'ACL']], tab['values']
# A new year+conference starts a group (top border); EMNLP's four tracks are one group.
assert tab['firsts'] == [1, 5, 6, 7], tab['firsts']
# arXiv before the Drive PDF; an unsafe link is dropped, never exported.
assert tab['values'][1][3:] == ['Ada, Grace', 'https://arxiv.org/abs/2601.00001']
assert tab['values'][2][4] == 'https://drive.google.com/file/d/y/view' and tab['values'][7][4] == ''
assert tab['counts'] == {'papers': 7, 'latest_year': '2026', 'without_link': 5}
reqs = acceptances.sheet_requests(42, {'rowCount': 1000, 'columnCount': 26}, tab)
cells = next(r['updateCells'] for r in reqs if 'updateCells' in r)
assert cells['rows'][5]['values'][1]['userEnteredValue'] == {'stringValue': '=HYPERLINK("x")'}  # stays text
assert cells['rows'][1]['values'][4]['userEnteredFormat']['textFormat']['link'] == {'uri': 'https://arxiv.org/abs/2601.00001'}
assert 'borders' in cells['rows'][5]['values'][0]['userEnteredFormat'] and 'borders' not in cells['rows'][2]['values'][0]['userEnteredFormat']
# A new year gets the heavy rule, a new conference within a year the light one.
assert tab['year_firsts'] == [1, 7], tab['year_firsts']
assert cells['rows'][7]['values'][0]['userEnteredFormat']['borders']['top']['style'] == 'SOLID_MEDIUM'
assert cells['rows'][5]['values'][0]['userEnteredFormat']['borders']['top']['style'] == 'SOLID'
assert cells['rows'][1]['values'][0]['userEnteredFormat']['horizontalAlignment'] == 'CENTER'
# Authors are one clean line; rows grow to fit long author lists instead of clipping them.
assert acceptances.authors_cell(['\nAda  Lovelace', 'Grace', '']) == 'Ada Lovelace, Grace'
assert acceptances.wrapped_lines('short', 420, 6.4) == 1 and acceptances.wrapped_lines('word ' * 100, 420, 6.4) >= 7
many = ['2026', 'T', 'EMNLP', ', '.join(f'Author Number{i}' for i in range(30)), '']
assert acceptances.row_height(many) > 100 and acceptances.row_height(['2026', 'T', 'X', 'Ada', '']) == 42
heights = [(r['updateDimensionProperties']['range']['startIndex'], r['updateDimensionProperties']['range']['endIndex'])
           for r in reqs if r.get('updateDimensionProperties', {}).get('range', {}).get('dimension') == 'ROWS']
assert heights[0] == (0, 1) and heights[1][0] == 1 and heights[-1][1] == len(tab['values'])
assert acceptances.sheet_requests(42, {}, acceptances.acceptance_sheet([]))  # an empty list still writes the header
# Adoption: an unprotected tab with only its header (or nothing) is taken over; typed rows stop the export.
assert acceptances.adoptable([]) and acceptances.adoptable([['year', 'paper title', 'conference', 'authors', 'paper_link']])
assert not acceptances.adoptable([['year', 'paper title', 'conference', 'authors', 'paper_link'], ['2026', 'Typed by a person']])
assert not acceptances.adoptable([['Title', 'Venue']])
unprotected = {'properties': {'title': acceptances.TITLE, 'sheetId': 7, 'gridProperties': {'rowCount': 1000}}}
setup, grid, title, adopting = refresh.acceptance_tab_requests([unprotected], 7, 'bot@x.com', {'bot@x.com', 'pi@x.com'})
assert adopting and title == acceptances.TITLE and grid == {'rowCount': 1000}
assert setup[0]['addProtectedRange']['protectedRange']['editors']['users'] == ['bot@x.com', 'pi@x.com']
renamed = dict(unprotected, properties=dict(unprotected['properties'], title='Acceptances'),
               protectedRanges=[{'range': {'sheetId': 7}, 'editors': {'users': ['bot@x.com']}}])
assert refresh.acceptance_tab_requests([renamed], 7, 'bot@x.com', {'bot@x.com'})[:4:2] == ([], 'Acceptances')
for bad in ([{'range': {'sheetId': 7}, 'editors': {'users': ['bot@x.com', 'stranger@x.com']}}],
            [{'range': {'sheetId': 7}, 'warningOnly': True}]):
    try:
        refresh.acceptance_tab_requests([dict(unprotected, protectedRanges=bad)], 7, 'bot@x.com', {'bot@x.com'})
        raise AssertionError('changed protection accepted')
    except ValueError:
        pass
created = refresh.acceptance_tab_requests([], 7, 'bot@x.com', {'bot@x.com'})[0]
assert created[0]['addSheet']['properties']['title'] == acceptances.TITLE and 'addProtectedRange' in created[1]
assert acceptances.venue_name('EMNLP 2026 Workshop NLP4PI ARR Commitment · Poster') == 'EMNLP Workshop NLP4PI'
assert acceptances.conference_cell({'Conference': 'EMNLP', 'Track': 'Workshop',
                                    'Accepted': 'EMNLP 2026 Workshop WiNLP ARR commitment'}) == 'EMNLP Workshop WiNLP'
print('PASS: acceptances tab from the PaperList snapshot, newest year first, conference grouped, safe links, adopted then protected')

# Subscription / financial support needs: one line per expense, rough totals per category and
# currency, a missing amount counted rather than read as zero. Synthetic entries only.
needs = exporter.financial_support_cells([
    {'category': 'ai_subscription', 'amount': 200, 'currency': 'USD', 'description': 'Agent API credits',
     'pi_permission': 'Yes, expense it'},
    {'category': 'ai_subscription', 'amount': 40.5, 'currency': 'usd', 'description': 'Chat plan'},
    {'category': 'travel', 'currency': 'CAD', 'description': 'Train to workshop'},
    'not a row',
])
assert needs['financial_support_needs'].split('\n') == [
    'AI agent / subscription · USD 200 · Agent API credits · PI: "Yes, expense it"',
    'AI agent / subscription · USD 40.5 · Chat plan · PI permission not recorded',
    'Travel · amount not given · Train to workshop · PI permission not recorded',
]
assert needs['financial_support_totals'] == 'AI agent / subscription: USD 240.5; 1 without an amount'
assert exporter.financial_support_cells(None) == {'financial_support_needs': '', 'financial_support_totals': ''}
assert exporter.people_section('financial_support_needs') == 'Funding' in refresh.PEOPLE_SECTION_COLOURS
assert 'financial_support_needs' not in exporter.PEOPLE_SEARCH_FIELDS
print('PASS: financial support needs export as readable lines with per-category totals, kept out of search')
