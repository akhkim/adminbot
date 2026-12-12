#!/usr/bin/env python3
"""Operator-approved six-hourly (Toronto time) database export to the protected AdminBot tabs (people, papers, letters, acceptances)."""
import argparse
import datetime
import importlib.util
import json
import re
import os
import shlex
import sqlite3
import subprocess
import tempfile
from pathlib import Path

spec = importlib.util.spec_from_file_location('exporter', Path(__file__).with_name('adminbot-sheet-export.py'))
exporter = importlib.util.module_from_spec(spec)
spec.loader.exec_module(exporter)
letters_spec = importlib.util.spec_from_file_location('letters', Path(__file__).with_name('adminbot-letter-export.py'))
letters = importlib.util.module_from_spec(letters_spec)
letters_spec.loader.exec_module(letters)
LETTERS_SHEET_ID = 730514001
acceptance_spec = importlib.util.spec_from_file_location('acceptances', Path(__file__).with_name('adminbot-acceptance-export.py'))
acceptances = importlib.util.module_from_spec(acceptance_spec)
acceptance_spec.loader.exec_module(acceptances)
ACCEPTANCE_SHEET_ID = 1274660812
PROTECTION_NOTE = 'Written by AdminBot every 6 hours; edits here are overwritten'
MAX_DATABASE_AGE = datetime.timedelta(hours=24)


class StaleDatabaseError(RuntimeError):
    pass


def require_fresh_database(database, now):
    """Refuse to publish a snapshot from a database no longer receiving writes."""
    path = Path(database)
    latest = path.stat().st_mtime
    wal = Path(str(path) + '-wal')
    if wal.exists():
        latest = max(latest, wal.stat().st_mtime)
    modified = datetime.datetime.fromtimestamp(latest, datetime.timezone.utc)
    if modified > now + datetime.timedelta(minutes=5) or now - modified > MAX_DATABASE_AGE:
        raise StaleDatabaseError('AdminBot database is stale or has a future modification time')

URGENCY_COLOURS = {'⛔': {'red': .96, 'green': .73, 'blue': .73}, '🔴': {'red': .99, 'green': .87, 'blue': .87}, '🟠': {'red': 1, 'green': .92, 'blue': .82},
                   '🟡': {'red': 1, 'green': .97, 'blue': .80}, '🟢': {'red': .89, 'green': .96, 'blue': .89}}
# What the PI reads first; always visible even when empty.
PAPER_CORE = exporter.PAPERS[:exporter.PAPERS.index('Blocker / next step') + 1]
# The frozen title stays narrow enough to leave room for the next columns on a phone.
PAPER_WIDTHS = {'Paper': 260, 'Urgency': 190, 'PI review': 150, 'Review for': 170, 'Review link': 280,
                'Due (Toronto)': 170, 'Requested by': 150, 'Requested on': 130, 'Request note': 320,
                'Venue deadline (Toronto)': 260, 'OpenReview': 300, 'Stage': 170, 'Lead': 150,
                'Incomplete': 260, 'Blocker / next step': 280, 'Link problems': 240, 'Still missing': 260, 'Authors': 360,
                'All artifact statuses': 300, 'Venue (as entered)': 220, 'Venue': 230, 'Conference': 150, 'Checks': 240, exporter.PAPER_ID: 160,
                'tweet tags to copy': 420}
# Columns with a closed set of values get a dropdown of the values in use, so each filters by picking one.
PAPER_DROPDOWNS = ('Stage', 'Conference')


# PI review values drawn in bold red: the PI acts, or somebody must fix the link or the category.
ATTENTION_STATUSES = ('Needs PI review', 'Blocked: link access', 'Other')


PEOPLE_WIDTHS = {'name': 190, 'recommendation_letter_window': 260, 'search': 220, 'research_topics': 260, 'elevator_pitch': 260, 'projects': 220,
                 'papers_authored': 300, 'affiliation': 200, 'availability_notes': 240, 'time_off': 200,
                 'email': 210, 'calendar_email': 210, 'correspondence_email': 210, 'location': 180, 'role': 160,
                 'financial_support_needs': 360, 'financial_support_totals': 220}
# Header colour per PeopleList section, so the eye finds Contact or Links without reading every header.
PEOPLE_SECTION_COLOURS = {
    'Contact': {'red': .13, 'green': .37, 'blue': .45}, 'Lab': {'red': .18, 'green': .29, 'blue': .40},
    'Research': {'red': .35, 'green': .26, 'blue': .49}, 'Links & socials': {'red': .16, 'green': .42, 'blue': .30},
    'Location & availability': {'red': .55, 'green': .35, 'blue': .13}, 'Funding': {'red': .50, 'green': .22, 'blue': .30},
    'Search': {'red': .40, 'green': .45, 'blue': .51},
    exporter.PEOPLE_RECORDS_SECTION: {'red': .45, 'green': .49, 'blue': .54}}
PEOPLE_EMAILS = ('email', 'calendar_email', 'correspondence_email')
PEOPLE_URLS = ('one_on_one_folder_url', 'personal_website', 'linkedin_url', 'twitter_url', 'github_url', 'scholar_url',
               'acl_anthology_url', 'lesswrong_url', 'cv_url', 'intake_form_url', 'availability_doc_url')


LINK_URL = re.compile(r"https?://[A-Za-z0-9-]+(\.[A-Za-z0-9-]+)+(:\d+)?([/?#][A-Za-z0-9._~:/?#\[\]@!$&'()*+,;=%-]*)?")
LINK_EMAIL = re.compile(r"[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(\.[A-Za-z0-9-]+)+")


def people_link(field, text):
    """Where a PeopleList cell should open, or None. Only a cell that is one address becomes a link."""
    text = text.strip()
    if not text or any(c.isspace() for c in text):
        return None
    # Google rejects the whole batch for one malformed link, so anything unusual stays plain text.
    if field in PEOPLE_URLS and LINK_URL.fullmatch(text):
        return text
    if field in PEOPLE_EMAILS and LINK_EMAIL.fullmatch(text):
        return 'mailto:' + text
    if field == 'openreview_id' and text.startswith('~'):
        return 'https://openreview.net/profile?id=' + text
    return None


def whatsapp_link(text):
    digits = ''.join(c for c in text if c.isdigit())
    return 'https://wa.me/' + digits if text.strip().startswith('+') and 8 <= len(digits) <= 15 else None


def column_group_requests(properties, start, end):
    """One collapsible group over the secondary columns, collapsed only when it is first made.

    Later refreshes leave an existing group alone, so whoever expanded it keeps it expanded.
    """
    sid = properties['sheetId']
    groups = properties.get('columnGroups', [])
    if any(g['range'].get('startIndex') == start and g['range'].get('endIndex') == end and g.get('depth') == 1
           for g in groups):
        return []
    span = {'sheetId': sid, 'dimension': 'COLUMNS', 'startIndex': start, 'endIndex': end}
    requests = [{'deleteDimensionGroup': {'range': {**g['range'], 'sheetId': sid}}}
                for g in sorted(groups, key=lambda g: -g.get('depth', 1))]
    return requests + [
        {'updateDimensionProperties': {'range': span, 'properties': {'hiddenByUser': False}, 'fields': 'hiddenByUser'}},
        {'addDimensionGroup': {'range': span}},
        {'updateDimensionGroup': {'dimensionGroup': {'range': span, 'depth': 1, 'collapsed': True},
                                  'fields': 'collapsed'}},
    ]


def people_style_requests(properties, values, fields, source_values):
    """Sectioned, readable PeopleList: coloured section headers, clickable contacts, one [+] group for the rest.

    values carries the header labels; fields is the same columns as database field names.
    """
    sid = properties['sheetId']
    row_count = len(values)
    core = len([field for field in exporter.PEOPLE_PRIORITY if field in fields])
    area = {'sheetId': sid, 'startRowIndex': 0, 'endRowIndex': row_count, 'startColumnIndex': 0,
            'endColumnIndex': len(fields)}
    muted = {'red': .42, 'green': .47, 'blue': .53}
    requests = [
        {'repeatCell': {'range': {**area, 'startRowIndex': 1}, 'cell': {'userEnteredFormat': {
            'textFormat': {'fontFamily': 'Arial', 'fontSize': 10, 'bold': False,
                           'foregroundColor': {'red': .15, 'green': .19, 'blue': .24}},
            'verticalAlignment': 'MIDDLE', 'wrapStrategy': 'CLIP'}},
            'fields': 'userEnteredFormat.textFormat,userEnteredFormat.verticalAlignment,userEnteredFormat.wrapStrategy'}},
        {'repeatCell': {'range': {**area, 'startRowIndex': 1, 'endColumnIndex': 1}, 'cell': {'userEnteredFormat': {
            'textFormat': {'bold': True}}}, 'fields': 'userEnteredFormat.textFormat.bold'}},
        {'updateDimensionProperties': {'range': {'sheetId': sid, 'dimension': 'ROWS', 'startIndex': 0, 'endIndex': 1},
            'properties': {'pixelSize': 40}, 'fields': 'pixelSize'}},
        {'updateDimensionProperties': {'range': {'sheetId': sid, 'dimension': 'ROWS', 'startIndex': 1, 'endIndex': row_count},
            'properties': {'pixelSize': 26}, 'fields': 'pixelSize'}},
        {'updateSheetProperties': {'properties': {'sheetId': sid, 'gridProperties': {'hideGridlines': True}},
            'fields': 'gridProperties.hideGridlines'}},
        {'updateCells': {'range': {**area, 'endRowIndex': 1}, 'rows': [{'values': [
            {'userEnteredFormat': {'backgroundColor': PEOPLE_SECTION_COLOURS[exporter.people_section(field)],
                                   'textFormat': {'fontFamily': 'Arial', 'fontSize': 10, 'bold': True,
                                                  'foregroundColor': {'red': 1, 'green': 1, 'blue': 1}},
                                   'verticalAlignment': 'MIDDLE', 'wrapStrategy': 'WRAP'},
             'note': exporter.people_section(field) + (f' · {field}' if exporter.people_label(field) != field else '')}
            for field in fields]}],
            'fields': 'userEnteredFormat.backgroundColor,userEnteredFormat.textFormat,'
                      'userEnteredFormat.verticalAlignment,userEnteredFormat.wrapStrategy,note'}},
    ]
    if 'search' in fields:
        index = fields.index('search')
        requests.append({'repeatCell': {'range': {**area, 'startRowIndex': 1, 'startColumnIndex': index,
                                                  'endColumnIndex': index + 1},
            'cell': {'userEnteredFormat': {'textFormat': {'fontSize': 9, 'foregroundColor': muted}}},
            'fields': 'userEnteredFormat.textFormat.fontSize,userEnteredFormat.textFormat.foregroundColor'}})
    link_style = {'underline': True, 'foregroundColor': {'red': .12, 'green': .34, 'blue': .67}}
    for index, field in enumerate(fields):
        folder_column = field == 'one_on_one_folder_url'
        requests.append({'updateDimensionProperties': {'range': {'sheetId': sid, 'dimension': 'COLUMNS',
            'startIndex': index, 'endIndex': index + 1}, 'properties': {
                'pixelSize': PEOPLE_WIDTHS.get(field, 140), **({'hiddenByUser': False} if folder_column else {})},
            'fields': 'pixelSize,hiddenByUser' if folder_column else 'pixelSize'}})
        if field in PEOPLE_URLS + PEOPLE_EMAILS + ('openreview_id', 'whatsapp'):
            # Every row is rewritten, so a link never stays on a cell after its person moved rows.
            targets = [whatsapp_link(str(row[index])) if field == 'whatsapp' else people_link(field, str(row[index]))
                       for row in source_values[1:]]
            requests.append({'updateCells': {'range': {**area, 'startRowIndex': 1, 'startColumnIndex': index,
                                                       'endColumnIndex': index + 1},
                'rows': [{'values': [{'textFormatRuns': [{'startIndex': 0, 'format': {**link_style, 'link': {'uri': url}}}]
                                      if url else []}]} for url in targets],
                'fields': 'textFormatRuns'}})
    if core < len(fields):
        requests += column_group_requests(properties, core, len(fields))
    return requests


def status_note(counts):
    """Header note on 'PI review': how many papers carry each value; Other means a rule is missing."""
    lines = [f'{value}: {counts[value]}' for value in exporter.PI_REVIEW_VALUES if counts.get(value)]
    if counts.get('Other'):
        lines.append('Other = no standard status fits; add a rule in PI_REVIEW_RULES.')
    return 'Papers by PI review status\n' + '\n'.join(lines)


def column_range(area, name, start_row=1):
    index = exporter.PAPERS.index(name)
    return {**area, 'startRowIndex': start_row, 'startColumnIndex': index, 'endColumnIndex': index + 1}


def link_runs(pairs, style):
    """One clickable run per label in 'A · B · C'; separators stay plain. Indexes match the cell text exactly."""
    runs, position = [], 0
    for number, (label, url) in enumerate(pairs):
        if number:
            runs.append({'startIndex': position, 'format': {}})
            position += len(exporter.LINK_SEPARATOR.encode('utf-16-le')) // 2
        runs.append({'startIndex': position, 'format': {**style, 'link': {'uri': url}}})
        position += len(label.encode('utf-16-le')) // 2
    return runs


def paper_style_requests(properties, values, links, counts=None):
    sid = properties['sheetId']
    row_count = len(values)
    headers = list(exporter.PAPERS)
    area = {'sheetId': sid, 'startRowIndex': 0, 'endRowIndex': row_count,
            'startColumnIndex': 0, 'endColumnIndex': len(headers)}
    requests = [
        {'repeatCell': {'range': area, 'cell': {'userEnteredFormat': {
            'textFormat': {'fontFamily': 'Arial', 'fontSize': 10, 'bold': False,
                           'foregroundColor': {'red': .15, 'green': .19, 'blue': .24}},
            'verticalAlignment': 'TOP', 'wrapStrategy': 'WRAP'}},
            'fields': 'userEnteredFormat.textFormat,userEnteredFormat.verticalAlignment,userEnteredFormat.wrapStrategy'}},
        {'repeatCell': {'range': {**area, 'endRowIndex': 1}, 'cell': {'userEnteredFormat': {
            'textFormat': {'fontFamily': 'Arial', 'fontSize': 11, 'bold': True,
                           'foregroundColor': {'red': 1, 'green': 1, 'blue': 1}},
            'verticalAlignment': 'MIDDLE'}},
            'fields': 'userEnteredFormat.textFormat,userEnteredFormat.verticalAlignment'}},
        {'repeatCell': {'range': column_range(area, 'Paper'), 'cell': {'userEnteredFormat': {'textFormat': {'bold': True}}},
            'fields': 'userEnteredFormat.textFormat.bold'}},
        {'repeatCell': {'range': column_range(area, exporter.PAPER_ID), 'cell': {'userEnteredFormat': {
            'wrapStrategy': 'CLIP', 'textFormat': {'fontSize': 9, 'foregroundColor': {'red': .42, 'green': .47, 'blue': .53}}}},
            'fields': 'userEnteredFormat.wrapStrategy,userEnteredFormat.textFormat.fontSize,userEnteredFormat.textFormat.foregroundColor'}},
        {'updateDimensionProperties': {'range': {'sheetId': sid, 'dimension': 'ROWS', 'startIndex': 0, 'endIndex': 1},
            'properties': {'pixelSize': 36}, 'fields': 'pixelSize'}},
        # Long notes remain in the cell; a bounded row height keeps the PI's overview scannable.
        {'updateDimensionProperties': {'range': {'sheetId': sid, 'dimension': 'ROWS', 'startIndex': 1, 'endIndex': row_count},
            'properties': {'pixelSize': 60}, 'fields': 'pixelSize'}},
        {'updateSheetProperties': {'properties': {'sheetId': sid, 'gridProperties': {'hideGridlines': True}},
            'fields': 'gridProperties.hideGridlines'}},
    ]
    core = len(PAPER_CORE)
    grouping = column_group_requests(properties, core, len(headers))
    for index, name in enumerate(headers):
        empty = not any(str(row[index]).strip() for row in values[1:])
        # Inside the [+] group only empty columns are hidden; showing the rest is the group's job.
        hidden = name not in PAPER_CORE and empty
        fields = 'pixelSize,hiddenByUser' if index < core or hidden else 'pixelSize'
        requests.append({'updateDimensionProperties': {'range': {'sheetId': sid, 'dimension': 'COLUMNS',
            'startIndex': index, 'endIndex': index + 1}, 'properties': {
                'pixelSize': PAPER_WIDTHS.get(name, 120 if name in exporter.LINK_COLUMNS else 160),
                'hiddenByUser': hidden},
            'fields': fields}})
        if index == core - 1:
            requests += grouping
    # Columns left over from the previous, wider layout.
    if properties['gridProperties']['columnCount'] > len(headers):
        requests.append({'updateDimensionProperties': {'range': {'sheetId': sid, 'dimension': 'COLUMNS',
            'startIndex': len(headers), 'endIndex': properties['gridProperties']['columnCount']},
            'properties': {'hiddenByUser': True}, 'fields': 'hiddenByUser'}})
    link_colour = {'underline': True, 'foregroundColor': {'red': .12, 'green': .34, 'blue': .67}}
    for name in exporter.LINK_COLUMNS:
        index = headers.index(name)
        requests.append({'updateCells': {'range': column_range(area, name),
            'rows': [{'values': [{'textFormatRuns': link_runs(row[index], link_colour)}]} for row in links[1:]],
            'fields': 'textFormatRuns'}})
    urgency, review = headers.index('Urgency'), headers.index('PI review')
    requests.append({'updateCells': {'range': {**area, 'startRowIndex': 1, 'startColumnIndex': urgency,
                                               'endColumnIndex': review + 1},
        'rows': [{'values': [
            {'userEnteredFormat': {'backgroundColor': URGENCY_COLOURS[row[urgency][:1]], 'textFormat': {'bold': True}}}
            if row[urgency][:1] in URGENCY_COLOURS else {},
            {'userEnteredFormat': {'textFormat': {'bold': True, 'foregroundColor': {'red': .70, 'green': .11, 'blue': .11}}}}
            if exporter.status_kind(row[review]) in ATTENTION_STATUSES else {}]} for row in values[1:]],
        'fields': 'userEnteredFormat.backgroundColor,userEnteredFormat.textFormat.bold,userEnteredFormat.textFormat.foregroundColor'}})
    requests.append({'updateCells': {'range': {**area, 'startRowIndex': 0, 'endRowIndex': 1,
                                               'startColumnIndex': review, 'endColumnIndex': review + 1},
        'rows': [{'values': [{'note': status_note(counts or {})}]}], 'fields': 'note'}})
    requests.append({'updateCells': {'range': column_range(area, 'tweet tags to copy', 0) | {'endRowIndex': 1},
        'rows': [{'values': [{'note': 'Copyable public links and credits, not a complete tweet. '
            'Author order is preserved. Untagged names have no unambiguous stored X handle. '
            'Affiliations are PI-supplied and are not funding/support credits. '
            'Review before posting; split long credits across posts.'}]}], 'fields': 'note'}})
    return requests


# Read by the AdminBot service's paper nudge: the links each paper's authors must fix so the PI can
# open them. Next to the database, where the setgid state directory makes it group-readable.
LINK_PROBLEMS_FILE = 'paper-link-problems.json'


def write_link_problems(path, problems, timestamp):
    """Replace path atomically with {generated_at, papers: {paper id: [problem, ...]}}; mode 640."""
    temporary = path.with_name(path.name + '.tmp')
    fd = os.open(temporary, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o640)
    with os.fdopen(fd, 'w') as handle:
        json.dump({'generated_at': timestamp, 'papers': problems}, handle, sort_keys=True)
    os.chmod(temporary, 0o640)
    temporary.replace(path)


# Columns kept off the shared PeopleList (2026-12-04, PI request): the 1:1 Drive folders are written only
# to the private people workbook, which the run refuses to fill while anyone-with-link can open it.
PRIVATE_PEOPLE_FIELDS = ('one_on_one_folder_url',)


def people_headers(private=False):
    columns = exporter.ordered_people_columns(exporter.PEOPLE_COLUMNS)
    return columns if private else [field for field in columns if field not in PRIVATE_PEOPLE_FIELDS]


def shared_people(values):
    """The PeopleList rows without the private columns."""
    keep = [index for index, field in enumerate(values[0]) if field not in PRIVATE_PEOPLE_FIELDS]
    return [[row[index] for index in keep] for row in values]


def shared_batch(batch):
    return {**batch, 'data': [{**item, 'values': shared_people(item['values'])} if "'PeopleList'" in item['range']
                              else item for item in batch['data']]}


def open_permissions(permissions):
    """Sharing that reaches beyond named people: a link anyone can open, or a whole domain."""
    return [p for p in permissions if p.get('type') in ('anyone', 'domain')]


def sheet_values(title, values):
    """The cells as written: PeopleList labels headers and keeps folder URLs behind short link text."""
    if title != 'PeopleList':
        return values
    folder = values[0].index('one_on_one_folder_url') if 'one_on_one_folder_url' in values[0] else -1
    return [[exporter.people_label(field) for field in values[0]],
            *[[('Open folder' if index == folder and str(value).strip() else value)
               for index, value in enumerate(row)] for row in values[1:]]]


def refresh_requests(batch, properties, private=False):
    """Requests for the shared PeopleList and PaperList, or (private) for the full PeopleList alone."""
    requests = []
    expected = {'PeopleList': people_headers(private)} if private else {
        'PeopleList': people_headers(), 'PaperList': list(exporter.PAPERS)}
    if [item['range'].split("'")[1] for item in batch['data']] != list(expected):
        raise ValueError('Unexpected export tabs')
    for item in batch['data']:
        title = item['range'].split("'")[1]
        headers = expected[title]
        values = item['values']
        if values[0] != headers or len(values) < 2:
            raise ValueError('Unexpected headers or empty export; previous snapshot retained')
        if any(len(row) != len(headers) or any(len(str(value)) > 50000 for value in row) for row in values):
            raise ValueError('Invalid export dimensions or oversized cell')
        id_column = headers.index(exporter.PAPER_ID if title == 'PaperList' else 'id')
        ids = [row[id_column] for row in values[1:]]
        if not all(ids) or len(ids) != len(set(ids)):
            raise ValueError('Missing or duplicate record IDs')
        field_names = headers
        values = sheet_values(title, values)
        headers = values[0]
        label = exporter.people_label if title == 'PeopleList' else str
        p = properties[title]
        sid = p['sheetId']
        grid = p['gridProperties']
        requests.extend([
            {'updateSheetProperties': {'properties': {'sheetId': sid, 'gridProperties': {
                'rowCount': max(grid['rowCount'], len(values)),
                'columnCount': max(grid['columnCount'], len(headers)),
                'frozenRowCount': 1, 'frozenColumnCount': 1}},
                'fields': 'gridProperties.rowCount,gridProperties.columnCount,gridProperties.frozenRowCount,gridProperties.frozenColumnCount'}},
            # Clear and write are in one atomic batch: deleted records cannot linger.
            # PaperList also drops old formats so hyperlinks from a previous layout cannot sit on new data.
            {'repeatCell': {'range': {'sheetId': sid, 'startRowIndex': 0 if title == 'PaperList' else 1}, 'cell': {},
                'fields': 'userEnteredValue,userEnteredFormat' if title == 'PaperList' else 'userEnteredValue'}},
            {'updateCells': {'range': {'sheetId': sid, 'startRowIndex': 0, 'endRowIndex': len(values),
                'startColumnIndex': 0, 'endColumnIndex': len(headers)},
                'rows': [{'values': [{'userEnteredValue': {'stringValue': str(value)}} for value in row]} for row in values],
                'fields': 'userEnteredValue'}},
        ])
        table_range = {'sheetId': sid, 'startRowIndex': 0, 'endRowIndex': len(values),
                       'startColumnIndex': 0, 'endColumnIndex': len(headers)}
        tables = p.get('tables', [])
        if len(tables) > 1 or (tables and tables[0]['name'] != title):
            raise ValueError('Unexpected export table identity')
        columns = [{'columnIndex': i, 'columnName': name, 'columnType': 'TEXT'}
                   for i, name in enumerate(headers)]
        for name in PAPER_DROPDOWNS if title == 'PaperList' else ('status',):
            index = headers.index(label(name))
            options = sorted({row[index] for row in values[1:] if row[index]})
            if options:
                columns[index].update(columnType='DROPDOWN', dataValidationRule={'condition': {
                    'type': 'ONE_OF_LIST', 'values': [{'userEnteredValue': value} for value in options]}})
        table = {'name': title, 'range': table_range, 'columnProperties': columns,
                 'rowsProperties': {
                     'headerColorStyle': {'rgbColor': {'red': .18, 'green': .29, 'blue': .40}},
                     'firstBandColorStyle': {'rgbColor': {'red': 1, 'green': 1, 'blue': 1}},
                     'secondBandColorStyle': {'rgbColor': {'red': .97, 'green': .98, 'blue': .99}}}}
        if tables:
            requests.append({'updateTable': {'table': {**table, 'tableId': tables[0]['tableId']},
                'fields': 'range,columnProperties,rowsProperties'}})
        else:
            requests.append({'clearBasicFilter': {'sheetId': sid}})
            requests.extend({'deleteBanding': {'bandedRangeId': band['bandedRangeId']}}
                            for band in p.get('bandedRanges', []))
            requests.append({'addTable': {'table': table}})
        views = [(title + ' sort and filter', None, None)]
        if title == 'PaperList':
            for obsolete in ('Awaiting PI approval', 'By PI approval', 'By review category', 'By paper state', 'By year', 'By track'):
                requests.extend({'deleteFilterView': {'filterId': v['filterViewId']}}
                                for v in p.get('filterViews', []) if v['title'] == obsolete)
            # The export is already ordered by urgency, so the queue view only filters.
            views += [('PI review queue', None, ('PI review', 'Needs PI review')), ('Incomplete', None, ('Incomplete', None)),
                      ('By PI review status', 'PI review', None), ('By review type', 'Review for', None),
                      ('By conference', 'Conference', None), ('By venue', 'Venue', None), ('By stage', 'Stage', None),
                      ('Blocked', None, ('PI review', 'Blocked: link access'))]
        else:
            views += [('Full members', None, ('member_type', 'full', 'TEXT_CONTAINS')),
                      ('By joined date', 'join_date', None),
                      ('Review inactive members', 'membership_review', ('membership_review', 'Review inactive')),
                      ('By membership type', 'member_type', None)]
            requests.extend({'deleteFilterView': {'filterId': v['filterViewId']}}
                            for v in p.get('filterViews', []) if v['title'] == 'By Slack active channel')
        for view_title, sort_column, criterion in views:
            view = next((v for v in p.get('filterViews', []) if v['title'] == view_title), None)
            if view and tables and view.get('tableId') != tables[0]['tableId']:
                # Sheets does not convert a range-backed view into a table view in place.
                requests.append({'deleteFilterView': {'filterId': view['filterViewId']}})
                view = None
            specification = {'tableId': tables[0]['tableId']} if tables else {'range': table_range}
            fields = 'range,namedRangeId,tableId' if tables else 'range'
            if sort_column:
                specification['sortSpecs'] = [{'dimensionIndex': headers.index(label(column)), 'sortOrder': 'ASCENDING'}
                                              for column in [sort_column, 'Paper' if title == 'PaperList' else 'name']]
                fields += ',sortSpecs'
            if criterion:
                kind = criterion[2] if len(criterion) > 2 else 'TEXT_EQ'
                specification['criteria'] = {str(headers.index(label(criterion[0]))): {'condition': {
                    'type': kind, 'values': [{'userEnteredValue': criterion[1]}]} if criterion[1] else {
                    'type': 'NOT_BLANK'}}}
                fields += ',criteria'
            if view:
                requests.append({'updateFilterView': {'filter': {**specification, 'filterViewId': view['filterViewId']},
                    'fields': fields}})
            else:
                requests.append({'addFilterView': {'filter': {**specification, 'title': view_title}}})
        if title == 'PeopleList':
            # The header row is kept for the table; headers of columns a narrower export dropped are blanked
            # here, once the table no longer spans them. A grid exactly as wide as the export has none, and
            # Sheets rejects a range that starts past the last column.
            if grid['columnCount'] > len(headers):
                requests.append({'repeatCell': {'range': {'sheetId': sid, 'startRowIndex': 0, 'endRowIndex': 1,
                    'startColumnIndex': len(headers)}, 'cell': {}, 'fields': 'userEnteredValue,userEnteredFormat,note'}})
            requests.extend(people_style_requests(p, values, field_names, item['values']))
        if title == 'PaperList':
            requests.extend(paper_style_requests(p, values, batch['paperLinks'], batch.get('statusCounts')))
    return requests



def editor_requests(sheets, writer, wanted):
    """Add the approved editors to every protection the bot itself may edit, on every tab.

    A protection the bot is not an editor of (owner-only) cannot be changed by it; those are
    returned by title so the run can report them instead of failing.
    """
    requests, locked = [], []
    for sheet in sheets:
        for protection in sheet.get('protectedRanges', []):
            if protection.get('warningOnly'):
                continue
            users = protection.get('editors', {}).get('users', [])
            present = {email.lower() for email in users}
            missing = [email for email in wanted if email.lower() not in present]
            if not missing:
                continue
            if writer not in present:
                locked.append(sheet['properties']['title'])
                continue
            requests.append({'updateProtectedRange': {'protectedRange': {
                'protectedRangeId': protection['protectedRangeId'],
                'editors': {**protection.get('editors', {}), 'users': users + missing}}, 'fields': 'editors'}})
    return requests, sorted(set(locked))


def letter_tab_requests(sheets, sheet_id, writer, editors, neighbours=()):
    """Create the letters tab with whole-tab protection on first run; afterwards insist it is unchanged.

    The tab sits right after the People and Papers tabs (`neighbours`, by sheet id) and is moved back there if dragged.
    """
    sheet = next((s for s in sheets if s['properties']['title'] == letters.TITLE), None)
    place = max((s['properties'].get('index', 0) for s in sheets if s['properties']['sheetId'] in neighbours), default=None)
    if sheet is None:
        if any(s['properties']['sheetId'] == sheet_id for s in sheets):
            raise ValueError('Letters tab id taken by another tab')
        where = {} if place is None else {'index': place + 1}
        return [{'addSheet': {'properties': {'sheetId': sheet_id, 'title': letters.TITLE, **where,
                    'gridProperties': {'rowCount': 200, 'columnCount': letters.WIDTH}, 'tabColorStyle': {
                    'rgbColor': {'red': .18, 'green': .29, 'blue': .40}}}}},
                {'addProtectedRange': {'protectedRange': {'range': {'sheetId': sheet_id},
                    'description': PROTECTION_NOTE,
                    'editors': {'users': sorted(editors)}}}}], {'rowCount': 200, 'columnCount': letters.WIDTH}
    if sheet['properties']['sheetId'] != sheet_id:
        raise ValueError('Letters tab identity changed')
    if not any(p['range'] == {'sheetId': sheet_id} and not p.get('warningOnly', False)
               and writer in {e.lower() for e in p.get('editors', {}).get('users', [])}
               and {e.lower() for e in p.get('editors', {}).get('users', [])} <= editors
               and not p.get('editors', {}).get('groups') and not p.get('editors', {}).get('domainUsersCanEdit')
               for p in sheet.get('protectedRanges', [])):
        raise ValueError('Letters tab protection missing or changed')
    # Sheets reads a move's index against the order before the move, so "after the neighbour" is place + 1 either way.
    if place is not None and sheet['properties'].get('index', 0) != place + 1:
        return [{'updateSheetProperties': {'properties': {'sheetId': sheet_id, 'index': place + 1}, 'fields': 'index'}}], \
            sheet['properties']['gridProperties']
    return [], sheet['properties']['gridProperties']


def exported_protection(sheet, sheet_id, writer, editors):
    """The whole-tab protection only the bot and approved editors can pass, as on PeopleList and PaperList."""
    return any(p['range'] == {'sheetId': sheet_id} and not p.get('warningOnly', False)
               and writer in {e.lower() for e in p.get('editors', {}).get('users', [])}
               and {e.lower() for e in p.get('editors', {}).get('users', [])} <= editors
               and not p.get('editors', {}).get('groups') and not p.get('editors', {}).get('domainUsersCanEdit')
               for p in sheet.get('protectedRanges', []))


def acceptance_tab_requests(sheets, sheet_id, writer, editors):
    """(setup requests, grid, tab title, adopting) for the acceptances tab, found by sheet id so a rename is harmless.

    The tab was made by people before AdminBot wrote it, so the first run adopts it: it adds the whole-tab
    protection (the caller first checks the tab holds no typed rows). Missing, it is recreated at the end.
    Once protected, a protection that changed stops this tab's export, as on the other exported tabs.
    """
    sheet = next((s for s in sheets if s['properties']['sheetId'] == sheet_id), None)
    protect = {'addProtectedRange': {'protectedRange': {'range': {'sheetId': sheet_id}, 'description': PROTECTION_NOTE,
                                                        'editors': {'users': sorted(editors)}}}}
    if sheet is None:
        if any(s['properties']['title'] == acceptances.TITLE for s in sheets):
            raise ValueError('Acceptance tab title taken by another tab')
        grid = {'rowCount': 200, 'columnCount': acceptances.WIDTH}
        return [{'addSheet': {'properties': {'sheetId': sheet_id, 'title': acceptances.TITLE, 'gridProperties': grid}}},
                protect], grid, acceptances.TITLE, False
    grid, title = sheet['properties']['gridProperties'], sheet['properties']['title']
    if exported_protection(sheet, sheet_id, writer, editors):
        return [], grid, title, False
    if any(p['range'] == {'sheetId': sheet_id} for p in sheet.get('protectedRanges', [])):
        raise ValueError('Acceptance tab protection changed')
    return [protect], grid, title, True


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--database', required=True)
    parser.add_argument('--config', required=True)
    parser.add_argument('--env-file', required=True)
    parser.add_argument('--gog', required=True)
    parser.add_argument('--status', required=True)
    args = parser.parse_args()
    os.umask(0o077)
    require_fresh_database(args.database, datetime.datetime.now(datetime.timezone.utc))
    config = json.loads(Path(args.config).read_text())
    env = os.environ.copy()
    # Only Google identity/keyring variables reach the child, not other service secrets.
    for line in Path(args.env_file).read_text().splitlines():
        line = line.strip().removeprefix('export ')
        if '=' in line:
            key, value = line.split('=', 1)
            if key in ('GOG_ACCOUNT', 'GOG_KEYRING_PASSWORD'):
                env[key] = shlex.split(value)[0]
    env['GOG_KEYRING_BACKEND'] = 'file'
    writer = env.get('GOG_ACCOUNT', '').lower()
    if writer != 'jinesis.adminbot@gmail.com':
        raise ValueError('Unexpected Google writer identity')

    def gog(arguments, timeout=60):
        result = subprocess.run([args.gog, '--no-input', '--json', *arguments], env=env,
                                capture_output=True, text=True, timeout=timeout)
        if result.returncode:
            # CLI stderr may contain credentials or fetched content; never log it.
            raise RuntimeError('Google CLI exit ' + str(result.returncode))
        return json.loads(result.stdout)

    spreadsheet = config['spreadsheet_id']
    ownership = gog(['--readonly', 'api', 'call', 'drive', 'v3', 'drive.files.get',
        '--params', json.dumps({'fileId': spreadsheet, 'fields': 'owners(emailAddress)'})])
    allowed_editors = {writer} | {owner['emailAddress'].lower() for owner in ownership['owners']}
    # Named people the operator approved as protected-tab editors; anyone else still stops the export.
    allowed_editors |= {email.lower() for email in config.get('extra_protection_editors', [])}
    metadata = gog(['--readonly', 'api', 'call', 'sheets', 'v4', 'sheets.spreadsheets.get',
        '--params', json.dumps({'spreadsheetId': spreadsheet, 'fields': 'sheets(properties,protectedRanges,filterViews,bandedRanges,tables,columnGroups)'})])
    properties = {}
    for title, key in [('PeopleList', 'people_sheet_id'), ('PaperList', 'papers_sheet_id')]:
        sheet = next(s for s in metadata['sheets'] if s['properties']['title'] == title)
        sid = config[key]
        if sheet['properties']['sheetId'] != sid:
            raise ValueError('Configured tab identity changed')
        if not any(p['range'] == {'sheetId': sid} and not p.get('warningOnly', False)
                   and writer in {email.lower() for email in p.get('editors', {}).get('users', [])}
                   and {email.lower() for email in p.get('editors', {}).get('users', [])} <= allowed_editors
                   and not p.get('editors', {}).get('groups')
                   and not p.get('editors', {}).get('domainUsersCanEdit')
                   for p in sheet.get('protectedRanges', [])):
            raise ValueError('Whole-tab export protection missing or changed')
        properties[title] = {**sheet['properties'], 'filterViews': sheet.get('filterViews', []),
                             'bandedRanges': sheet.get('bandedRanges', []), 'tables': sheet.get('tables', []),
                             'columnGroups': sheet.get('columnGroups', [])}
    # Keep the approved editors on the file and on every protected tab, so access never drifts and
    # nobody has to re-share by hand. Sharing is sent without notification emails.
    wanted = [email.lower() for email in config.get('extra_protection_editors', [])]
    editor_sync = {'locked_tabs': [], 'failed': False}
    try:
        shared = gog(['--readonly', 'api', 'call', 'drive', 'v3', 'drive.permissions.list',
            '--params', json.dumps({'fileId': spreadsheet, 'fields': 'permissions(emailAddress,role)'})])
        roles = {(p.get('emailAddress') or '').lower(): p.get('role') for p in shared.get('permissions', [])}
        for email in wanted:
            if roles.get(email) not in ('writer', 'owner'):
                gog(['api', 'call', 'drive', 'v3', 'drive.permissions.create', '--params',
                     json.dumps({'fileId': spreadsheet, 'sendNotificationEmail': False}), '--body',
                     json.dumps({'type': 'user', 'role': 'writer', 'emailAddress': email}), '--allow-write', '--force'])
        protections, editor_sync['locked_tabs'] = editor_requests(metadata['sheets'], writer, wanted)
        if protections:
            with tempfile.NamedTemporaryFile(mode='w', suffix='.json') as body:
                json.dump({'requests': protections}, body)
                body.flush()
                gog(['api', 'call', 'sheets', 'v4', 'sheets.spreadsheets.batchUpdate', '--params',
                     json.dumps({'spreadsheetId': spreadsheet}), '--body', '@' + body.name, '--allow-write', '--force'])
    except (RuntimeError, ValueError, subprocess.TimeoutExpired):
        editor_sync['failed'] = True
    timestamp = datetime.datetime.now(datetime.timezone.utc).isoformat()
    with sqlite3.connect(Path(args.database).resolve().as_uri() + '?mode=ro', uri=True, timeout=15) as connection:
        connection.execute('PRAGMA query_only=ON')
        urls = exporter.overleaf_urls(connection)
    # Logged-out Overleaf check of read links, cached for a day next to the status file; failures report nothing.
    try:
        access = exporter.overleaf_access(urls, Path(args.status).with_name('adminbot-overleaf-access-cache.json'),
                                          exporter.parse_time(timestamp))
    except OSError:
        access = {}
    with sqlite3.connect(Path(args.database).resolve().as_uri() + '?mode=ro', uri=True, timeout=15) as connection:
        connection.execute('PRAGMA query_only=ON')
        # Written every six hours by the OpenReview results job under the account that holds the login;
        # absent is fine (the citation-check table is the fallback). The PI's notification e-mails are
        # not read: they froze each paper at the title and status they were sent with.
        openreview = exporter.load_openreview_results(Path(args.database).with_name('openreview-author-results.json'))
        batch = exporter.snapshot(connection, timestamp, full_people=True, link_access=access, openreview=openreview)
    full_people = batch['data'][0]
    batch = shared_batch(batch)
    requests = refresh_requests(batch, properties)
    with tempfile.NamedTemporaryFile(mode='w', suffix='.json') as body:
        json.dump({'requests': requests}, body)
        body.flush()
        gog(['api', 'call', 'sheets', 'v4', 'sheets.spreadsheets.batchUpdate', '--params',
             json.dumps({'spreadsheetId': spreadsheet}), '--body', '@' + body.name, '--allow-write', '--force'])
    def readback(target, data):
        counts = []
        for item in data:
            title = item['range'].split("'")[1]
            values = sheet_values(title, item['values'])
            width = len(values[0])
            end = ''
            while width:
                width, remainder = divmod(width - 1, 26)
                end = chr(65 + remainder) + end
            actual = gog(['--readonly', 'sheets', 'get', target, f"'{title}'!A1:{end}{len(values) + 1}"])['values']
            actual = [row + [''] * (len(values[0]) - len(row)) for row in actual]
            if actual != values:
                raise RuntimeError('Export readback did not match database snapshot')
            counts.append(len(values) - 1)
        return counts

    counts = readback(spreadsheet, batch['data'])
    # The private people workbook is its own batch: a problem there is reported but never undoes the shared tabs.
    private_status = {'configured': False}
    if config.get('private_people_spreadsheet_id'):
        private_status = {'configured': True, 'failed': True}
        try:
            target = config['private_people_spreadsheet_id']
            shared = gog(['--readonly', 'api', 'call', 'drive', 'v3', 'drive.permissions.list', '--params',
                json.dumps({'fileId': target, 'fields': 'permissions(type,role)'})])
            if open_permissions(shared.get('permissions', [])):
                raise PermissionError('Private people workbook is shared by link or domain; not writing to it')
            private = gog(['--readonly', 'api', 'call', 'sheets', 'v4', 'sheets.spreadsheets.get', '--params',
                json.dumps({'spreadsheetId': target, 'fields': 'sheets(properties,filterViews,bandedRanges,tables,columnGroups)'})])
            sheet = next((s for s in private['sheets']
                          if s['properties']['sheetId'] == config['private_people_sheet_id']), None)
            if not sheet or sheet['properties']['title'] != 'PeopleList':
                raise ValueError('Configured private tab identity changed')
            tab = {'PeopleList': {**sheet['properties'], 'filterViews': sheet.get('filterViews', []),
                                  'bandedRanges': sheet.get('bandedRanges', []), 'tables': sheet.get('tables', []),
                                  'columnGroups': sheet.get('columnGroups', [])}}
            with tempfile.NamedTemporaryFile(mode='w', suffix='.json') as body:
                json.dump({'requests': refresh_requests({'data': [full_people]}, tab, private=True)}, body)
                body.flush()
                gog(['api', 'call', 'sheets', 'v4', 'sheets.spreadsheets.batchUpdate', '--params',
                     json.dumps({'spreadsheetId': target}), '--body', '@' + body.name, '--allow-write', '--force'])
            private_status = {'configured': True, 'failed': False, 'member_rows': readback(target, [full_people])[0]}
        except Exception as error:
            private_status['error'] = type(error).__name__
            print(timestamp, 'FAIL private people export:', type(error).__name__, flush=True)
    # The letters tab is its own batch: a problem there is reported but never undoes the tabs above.
    letter_status = {'failed': True}
    try:
        sid = config.get('letters_sheet_id', LETTERS_SHEET_ID)
        setup, grid = letter_tab_requests(metadata['sheets'], sid, writer, allowed_editors,
                                          {config['people_sheet_id'], config['papers_sheet_id']})
        with sqlite3.connect(Path(args.database).resolve().as_uri() + '?mode=ro', uri=True, timeout=15) as connection:
            connection.execute('PRAGMA query_only=ON')
            sheet = letters.letter_sheet(connection, timestamp, config.get('letter_follows', {}))
        with tempfile.NamedTemporaryFile(mode='w', suffix='.json') as body:
            json.dump({'requests': setup + letters.sheet_requests(sid, grid, sheet)}, body)
            body.flush()
            gog(['api', 'call', 'sheets', 'v4', 'sheets.spreadsheets.batchUpdate', '--params',
                 json.dumps({'spreadsheetId': spreadsheet}), '--body', '@' + body.name, '--allow-write', '--force'])
        end = chr(64 + letters.WIDTH)
        actual = gog(['--readonly', 'sheets', 'get', spreadsheet,
                      f"'{letters.TITLE}'!A1:{end}{len(sheet['values']) + 1}"]).get('values', [])
        actual = [row + [''] * (letters.WIDTH - len(row)) for row in actual]
        actual += [[''] * letters.WIDTH] * (len(sheet['values']) - len(actual))
        if actual != sheet['values']:
            raise RuntimeError('Letters readback did not match database snapshot')
        letter_status = {'failed': False, **sheet['counts']}
    except Exception as error:
        letter_status['error'] = type(error).__name__
        print(timestamp, 'FAIL letter export:', type(error).__name__, flush=True)
    # The acceptances tab is its own batch too, filled from the same snapshot as PaperList.
    acceptance_status = {'failed': True}
    try:
        sid = config.get('acceptance_sheet_id', ACCEPTANCE_SHEET_ID)
        setup, grid, title, adopting = acceptance_tab_requests(metadata['sheets'], sid, writer, allowed_editors)
        quoted = "'" + title.replace("'", "''") + "'"
        if adopting and not acceptances.adoptable(
                gog(['--readonly', 'sheets', 'get', spreadsheet, quoted + '!A1:Z']).get('values', [])):
            raise ValueError('Acceptance tab holds rows a person typed; not overwriting them')
        sheet = acceptances.acceptance_sheet(batch['accepted'])
        with tempfile.NamedTemporaryFile(mode='w', suffix='.json') as body:
            json.dump({'requests': setup + acceptances.sheet_requests(sid, grid, sheet)}, body)
            body.flush()
            gog(['api', 'call', 'sheets', 'v4', 'sheets.spreadsheets.batchUpdate', '--params',
                 json.dumps({'spreadsheetId': spreadsheet}), '--body', '@' + body.name, '--allow-write', '--force'])
        end = chr(64 + acceptances.WIDTH)
        actual = gog(['--readonly', 'sheets', 'get', spreadsheet,
                      f"{quoted}!A1:{end}{len(sheet['values']) + 1}"]).get('values', [])
        actual = [row + [''] * (acceptances.WIDTH - len(row)) for row in actual]
        actual += [[''] * acceptances.WIDTH] * (len(sheet['values']) - len(actual))
        if actual != sheet['values']:
            raise RuntimeError('Acceptance readback did not match database snapshot')
        acceptance_status = {'failed': False, 'adopted': adopting, **sheet['counts']}
    except Exception as error:
        acceptance_status['error'] = type(error).__name__
        print(timestamp, 'FAIL acceptance export:', type(error).__name__, flush=True)
    write_link_problems(Path(args.database).with_name(LINK_PROBLEMS_FILE), batch['linkProblems'], timestamp)
    status = Path(args.status)
    temporary = status.with_suffix('.tmp')
    temporary.write_text(json.dumps({'last_success_utc': timestamp,
        'member_rows': counts[0], 'paper_rows': counts[1], 'spreadsheet_id': spreadsheet,
        'pi_review_counts': batch['statusCounts'], 'editor_sync': editor_sync, 'letters': letter_status,
        'acceptances': acceptance_status, 'private_people': private_status}))
    temporary.replace(status)
    print(timestamp, 'PASS database export:', counts[0], 'people,', counts[1], 'papers,', letter_status.get('open_letters', 'no'), 'letters,',
          acceptance_status.get('papers', 'no'), 'acceptances,', private_status.get('member_rows', 'no'), 'private people', flush=True)


if __name__ == '__main__':
    try:
        main()
    except Exception as error:
        print(datetime.datetime.now(datetime.timezone.utc).isoformat(),
              'FAIL database export:', type(error).__name__, flush=True)
        raise SystemExit(1)
