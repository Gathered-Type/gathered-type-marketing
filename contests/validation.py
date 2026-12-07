"""Shared contact validation for the companion forms."""
import re
import unicodedata

from installation import INSTALLATION

SLUG = re.compile(r'^[a-z0-9][a-z0-9-]{0,61}[a-z0-9]$|^[a-z0-9]$')
EMAIL = re.compile(r'^[^\s@]+@[^\s@]+\.[^\s@]+$')

class Invalid(Exception):
    def __init__(self, message, status=400, code=None, retry_after=None):
        self.status, self.code = status, code
        self.retry_after = retry_after
        super().__init__(message)

def phone(value):
    value = str(value).translate(str.maketrans('០១២៣៤៥៦៧៨៩', '0123456789')).strip()
    if not re.fullmatch(r'\+?[0-9 ()\-.]+', value):
        raise Invalid(INSTALLATION['phoneInputError'], code='phone')
    digits = re.sub(r'\D', '', value)
    if not value.startswith('+'):
        calling_code = INSTALLATION['phoneCallingCode']
        if calling_code and re.fullmatch(r'0[1-9][0-9]{7,8}', digits):
            digits = calling_code + digits[1:]
        elif not calling_code or not digits.startswith(calling_code):
            raise Invalid(INSTALLATION['phonePrefixError'], code='phone')
    if not re.fullmatch(r'[1-9][0-9]{7,14}', digits):
        raise Invalid('Enter a complete phone number.', code='phone')
    return '+' + digits

def text(value, maximum, required=False):
    if not isinstance(value, str) or len(value.strip()) > maximum or (required and not value.strip()):
        raise Invalid('Check the form fields and try again.')
    return value.strip()


# Campaign forms support dot-atom mailboxes with DNS hostnames. Legacy forms
# retain their own validation rules.
MAIL_ATOM = r"[a-zA-Z0-9!#$%&'*+/=?^_`{|}~-]+"
MAIL_LOCAL = re.compile(rf'{MAIL_ATOM}(?:\.{MAIL_ATOM})*')
MAIL_LABEL = re.compile(r'[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?')


def campaign_text(value, maximum, required=False, *, multiline=False):
    result = text(value, maximum, required)
    allowed = '\r\n\t' if multiline else ''
    if any(char not in allowed and unicodedata.category(char) in ('Cc', 'Cs') for char in value):
        raise Invalid('Check the form fields and try again.')
    return result


def campaign_email(value, required=False):
    email = campaign_text(value, 191, required)
    if email:
        local, _, domain = email.partition('@')
        labels = domain.split('.')
        if (len(local) > 64 or not MAIL_LOCAL.fullmatch(local) or len(labels) < 2
                or not all(MAIL_LABEL.fullmatch(label) for label in labels)):
            raise Invalid('Enter a valid email address.', code='email')
    return email.lower()
