"""Conservative, explainable quality checks for archived submissions."""
from bisect import bisect_left, bisect_right
from collections import Counter, defaultdict
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timezone
import json
from pathlib import Path
import re
import shutil
import subprocess
from typing import NamedTuple

from campaign_contacts import phone_key

# Curated subset of disposable-email-domains/disposable-email-domains at
# 82653903b164da9bcbb92becc6b789aae77c8cfc (2026-11-18).
DISPOSABLE = frozenset(('10minutemail.com', 'discard.email', 'emailondeck.com', 'getnada.com',
                        'guerrillamail.com', 'guerrillamail.net', 'maildrop.cc', 'mailinator.com',
                        'sharklasers.com', 'temp-mail.org', 'yopmail.com'))
TYPOS = {
    'gmial.com': 'gmail.com', 'gamil.com': 'gmail.com', 'gmai.com': 'gmail.com',
    'gmal.com': 'gmail.com', 'gmail.con': 'gmail.com', 'gmaill.com': 'gmail.com',
    'yaho.com': 'yahoo.com', 'yahoo.con': 'yahoo.com', 'hotmial.com': 'hotmail.com',
    'hotmail.con': 'hotmail.com', 'outlok.com': 'outlook.com',
}
AUTOMATED = re.compile(r'^(?:no[._-]?reply|do[._-]?not[._-]?reply|postmaster|mailer[._-]?daemon|'
                  r'bounces?|auto[._-]?reply)$', re.I)
ROLE = frozenset(('abuse', 'admin', 'contact', 'info', 'office', 'sales', 'support', 'webmaster'))
TEST = re.compile(r'(?:test(?:ing)?[0-9]*|asdf+|qwerty|aaa+|xxx+|dummy|foobar|lorem ipsum)', re.I)
URL = re.compile(r'(?:https?://|www\.)[^\s<>"\']+', re.I)
MARKUP = re.compile(r'</?[a-z][\w:-]*(?:\s[^<>]*)?\s*/?>', re.I)
SCRIPT = re.compile(r'<\s*(?:script|iframe)\b|javascript\s*:', re.I)
PITCH = re.compile(r'\b(?:buy backlinks|seo services|search engine rankings|guest post(?:ing)? service|'
                   r'guaranteed crypto returns|crypto investment opportunity|buy viagra|buy cialis|'
                   r'online casino bonus|casino affiliate)\b', re.I)
GENERATED = re.compile(r'(?:[a-z]{0,8}[0-9]{6,}[a-z0-9]*|[bcdfghjklmnpqrstvwxyz0-9]{12,})', re.I)
NUMBERED = re.compile(r'([a-z][a-z._+-]{2,})([0-9]{1,8})', re.I)
ASCII_NAME = re.compile(r'[A-Za-z]+')
ADJACENT_CAPITALS = re.compile(r'[A-Z]{2}')
SHORT_ALPHANUMERIC = re.compile(r'[A-Za-z0-9]{8}')
EMBEDDED_DIGIT = re.compile(r'[A-Za-z][0-9]+[A-Za-z]')
LOWERCASE_TOKEN = re.compile(r'[a-z]{10}')
VOWELS = re.compile(r'[aeiouy]')
CONSONANT_RUN = re.compile(r'[^aeiouy]{5}')
DOWNLOAD_KINDS = frozenset(('ebook-request', 'coloring-pages-request'))
BOT_SUBMISSION = 'bot_submission'
BOT_ADDRESS = 'multiple_bot_names_at_address'
BOT_BURST = 'download_bot_burst'


class NameShape(NamedTuple):
    size: int
    capitals: int
    switches: int
    irregular: bool


def local_part(address):
    return address.partition('@')[0].split('+', 1)[0].lower()


def automated_address(address):
    return bool(AUTOMATED.fullmatch(local_part(address)))


def role_address(address):
    return automated_address(address) or local_part(address) in ROLE


def name_shape(value):
    if not ASCII_NAME.fullmatch(value):
        return NameShape(0, 0, 0, False)
    capitals = sum(letter.isupper() for letter in value[1:])
    switches = sum(a.isupper() != b.isupper() for a, b in zip(value, value[1:]))
    irregular = value[0].islower() or value[-1].isupper() or bool(ADJACENT_CAPITALS.search(value))
    return NameShape(len(value), capitals, switches, irregular)


def generated_name(shape, *, length=10, switches=3):
    return shape.size >= length and shape.capitals >= 2 and shape.switches >= switches and shape.irregular


def numbered_name_pair(first, last):
    if not all(SHORT_ALPHANUMERIC.fullmatch(value) for value in (first, last)):
        return False
    return (any(re.search(r'[a-z]', value) and re.search(r'[A-Z]', value) and re.search(r'[0-9]', value)
                for value in (first, last))
            and (sum(char.isdigit() for char in first + last) >= 2
                 or any(EMBEDDED_DIGIT.search(value) for value in (first, last))))


def identify_bot_names(rows):
    downloads = []
    lowercase_by_address = defaultdict(lambda: defaultdict(list))
    for row in rows:
        record = row.record
        _, given, family = record.name_fields
        full, first, last = (name_shape(value) for value in record.name_fields)
        if any(generated_name(shape) for shape in (full, first, last)):
            row.reasons[BOT_SUBMISSION] = 'invalid'
        if row.kind not in DOWNLOAD_KINDS:
            continue
        downloads.append((row, first, last))
        if (all(generated_name(shape, length=8, switches=2) for shape in (first, last))
                or numbered_name_pair(given, family)):
            row.reasons[BOT_SUBMISSION] = 'invalid'
        if not all(LOWERCASE_TOKEN.fullmatch(value) for value in (given, family)):
            continue
        if any(len(VOWELS.findall(value)) <= 1 or CONSONANT_RUN.search(value) for value in (given, family)):
            row.reasons[BOT_SUBMISSION] = 'invalid'
        if (record.profile['email'] and record.timestamp is not None
                and (row.kind == 'ebook-request' or LOWERCASE_TOKEN.fullmatch(record.profile['organization']))):
            lowercase_by_address[row.site, record.profile['email']][row.kind].append(row)

    # Check the shape of generated fields across contact and signup forms.
    for forms in lowercase_by_address.values():
        if len(forms) < 2:
            continue
        for kind, other_kind in (('ebook-request', 'coloring-pages-request'),
                                 ('coloring-pages-request', 'ebook-request')):
            other_times = sorted(row.record.timestamp for row in forms[other_kind])
            for row in forms[kind]:
                when = row.record.timestamp
                index = bisect_left(other_times, when - 60)
                if index < len(other_times) and other_times[index] <= when + 60:
                    row.reasons[BOT_SUBMISSION] = 'invalid'
    return downloads


def bot_signals(rows):
    """Only use strong name evidence to corroborate borderline download names."""
    downloads = identify_bot_names(rows)
    names_by_address = defaultdict(set)
    strong_by_site = defaultdict(list)
    for row, _, _ in downloads:
        if BOT_SUBMISSION not in row.reasons:
            continue
        record = row.record
        email = record.profile['email']
        if email:
            identity = tuple(sorted(value.casefold() for value in record.name_fields if value))
            names_by_address[row.site, email].add(identity)
        if record.timestamp is not None:
            strong_by_site[row.site].append(row)

    times_by_site = {site: sorted(row.record.timestamp for row in group) for site, group in strong_by_site.items()}
    for row, first, last in downloads:
        record = row.record
        email = record.profile['email']
        names = names_by_address.get((row.site, email), ())
        if BOT_SUBMISSION not in row.reasons:
            # Weak shapes also occur in genuine names. Require independent corroboration.
            if not (8 <= first.size <= 15 and 8 <= last.size <= 15 and first.capitals + last.capitals >= 2
                    and max(first.switches, last.switches) >= 2 and (first.irregular or last.irregular)):
                continue
            times = times_by_site.get(row.site, ())
            when = record.timestamp
            nearby = (when is not None and bool(names) and
                      bisect_right(times, when + 30) - bisect_left(times, when - 30) >= 4)
            if not (len(names) >= 3 or nearby or generated_name(name_shape(record.profile['organization']))):
                continue
            row.reasons[BOT_SUBMISSION] = 'invalid'
        if len(names) >= 3:
            row.reasons[BOT_ADDRESS] = 'suspect'

    periods = []
    for group in strong_by_site.values():
        group.sort(key=lambda row: row.record.timestamp)
        for left, right in cluster_intervals(group, 6, 60, minimum_addresses=2):
            periods.append(cluster_summary(BOT_BURST, group, left, right))
            for row in group[left:right + 1]:
                row.reasons[BOT_BURST] = 'suspect'
    return sorted(periods, key=lambda cluster: cluster['first'])


def classify(record, domains):
    reasons = {}
    email = record.profile['email']
    local, _, domain = email.partition('@')
    if record.invalid_email:
        reasons['email_syntax'] = 'invalid'
    if not (email or record.profile['phone'] or record.invalid_email):
        reasons['no_usable_email_or_phone'] = 'invalid'
    if role_address(email):
        reasons['role_address'] = 'invalid'
    if domain and domain.rsplit('.', 1)[-1] in ('invalid', 'localhost', 'local', 'onion'):
        reasons['impossible_domain'] = 'invalid'
    if domain in TYPOS:
        reasons['email_domain_typo'] = 'suspect'
    if any(domain == blocked or domain.endswith('.' + blocked) for blocked in DISPOSABLE):
        reasons['disposable_domain'] = 'suspect'
    if domains.get(domain) == 'unresolvable':
        reasons['domain_unresolvable'] = 'invalid'

    name, org, phone = (record.profile[key] for key in ('name', 'organization', 'phone'))
    if phone and not phone_key(phone):
        reasons['phone_format'] = 'suspect'
    if any(URL.search(value) or MARKUP.search(value) for value in (name, org)):
        reasons['link_or_markup_in_profile'] = 'suspect'
    if any(TEST.fullmatch(re.sub(r'\s+', ' ', v.strip())) for v in (name, org, local, record.free_text)):
        reasons['test_pattern'] = 'suspect'
    if re.fullmatch(r'test(?:ing)?[\s._-]+test(?:ing)?', name, re.I):
        reasons['test_pattern'] = 'suspect'
    flat_name = re.sub(r'[\s._-]', '', name).lower()
    if GENERATED.fullmatch(flat_name) or (flat_name == re.sub(r'[._-]', '', local)
                                          and GENERATED.fullmatch(local)):
        reasons['generated_identity'] = 'suspect'
    urls = URL.findall(record.free_text)
    if len(urls) >= 2 and (len(urls) >= 5 or sum(map(len, urls)) * 2 >= len(record.free_text)):
        reasons['link_dominated_text'] = 'suspect'
    if SCRIPT.search(record.free_text):
        reasons['script_in_text'] = 'suspect'
    if PITCH.search(record.free_text):
        reasons['spam_pitch'] = 'suspect'
    return reasons, TYPOS.get(domain)


def system_resolver(domain):
    """Ask dig's system-configured DNS resolver. Only a validated domain is sent."""
    for kind in ('MX', 'A', 'AAAA'):
        try:
            answer = subprocess.run(
                ['dig', '+time=2', '+tries=1', '+noall', '+comments', '+answer', '-t', kind, '-q', domain + '.'],
                stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, text=True, timeout=3, check=False,
            ).stdout
        except subprocess.TimeoutExpired:
            return 'inconclusive'
        status = re.search(r'\bstatus: (\w+)', answer)
        if status and status[1] == 'NXDOMAIN':
            return 'unresolvable'
        if not status or status[1] != 'NOERROR':
            return 'inconclusive'
        values = [parts[4:] for line in answer.splitlines() if line and not line.startswith(';')
                  and len(parts := line.split()) >= 5 and parts[3] == kind]
        if values:
            return 'unresolvable' if kind == 'MX' and values == [['0', '.']] else 'resolved'
    return 'unresolvable'


def domain_statuses(records, cache, resolver=None):
    if resolver is None:
        if not shutil.which('dig'):
            raise ValueError('Domain checking requires dig')
        resolver = system_resolver
    domains = {r.profile['email'].partition('@')[2] for r in records if r.profile['email']}
    cache = Path(cache)
    results = json.loads(cache.read_text(encoding='utf-8')) if cache.exists() else {}
    if not isinstance(results, dict) or any(value not in ('resolved', 'unresolvable', 'inconclusive')
                                            for value in results.values()):
        raise ValueError('invalid domain cache')
    return_cache = dict(results)
    missing = sorted(domains - results.keys())
    with ThreadPoolExecutor(max_workers=16) as pool:
        return_cache.update(zip(missing, pool.map(resolver, missing)))
    return {domain: return_cache[domain] for domain in domains}, return_cache


def cluster_intervals(group, minimum, seconds, *, distinct=False, minimum_addresses=0):
    left = 0
    members = Counter()
    intervals = []
    for right, row in enumerate(group):
        members[row.record.profile['email']] += 1
        while row.record.timestamp - group[left].record.timestamp > seconds:
            email = group[left].record.profile['email']
            members[email] -= 1
            if not members[email]:
                del members[email]
            left += 1
        addresses = len(members) - ('' in members)
        if (addresses if distinct else right - left + 1) >= minimum and addresses >= minimum_addresses:
            if intervals and intervals[-1][1] >= left:
                intervals[-1][1] = right
            else:
                intervals.append([left, right])
    return intervals


def cluster_summary(reason, group, left, right):
    return dict(reason=reason, records=right - left + 1,
                first=datetime.fromtimestamp(group[left].record.timestamp, timezone.utc).isoformat(),
                last=datetime.fromtimestamp(group[right].record.timestamp, timezone.utc).isoformat())


def volume_signals(records):
    groups = defaultdict(list)
    for row in records:
        if row.record.timestamp is None or row.quality == 'invalid' or not row.record.profile['email']:
            continue
        record = row.record
        email = record.profile['email']
        local, _, domain = email.partition('@')
        stream = row.site, row.kind
        groups['address_burst', stream, email].append(row)
        groups['domain_burst', stream, domain].append(row)
        message = ' '.join(record.free_text.casefold().split())
        if len(message) >= 24:
            groups['repeated_message', stream, message].append(row)
        numbered = NUMBERED.fullmatch(local)
        if numbered:
            groups['generated_burst', stream, numbered[1], domain].append(row)
        elif 'generated_identity' in row.reasons:
            groups['generated_burst', stream].append(row)
    thresholds = {
        'generated_burst': (5, 15, True),
        'repeated_message': (4, 7 * 86400, True),
        'address_burst': (8, 600, False),
        'domain_burst': (20, 60, True),
    }
    assigned = set()
    largest = None
    for reason, (minimum, seconds, distinct) in thresholds.items():
        for (signal, *_), group in groups.items():
            if signal != reason or len(group) < minimum:
                continue
            group.sort(key=lambda row: row.record.timestamp)
            for left, right in cluster_intervals(group, minimum, seconds, distinct=distinct):
                count = right - left + 1
                if largest is None or count > largest['records']:
                    largest = cluster_summary(reason, group, left, right)
                for row in group[left:right + 1]:
                    if row.record.request_id not in assigned:
                        row.reasons[reason] = 'suspect'
                        assigned.add(row.record.request_id)
    return largest
