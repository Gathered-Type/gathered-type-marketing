"""Private Ghost membership and verified proxy/Turnstile integrations."""
import ipaddress
import json
import logging
import socket
import urllib.request
import uuid
from urllib.error import HTTPError
from urllib.parse import urlencode

from validation import Invalid, campaign_email, campaign_text


class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None


# Never send a token to a redirected host or through an environment proxy.
HTTP = urllib.request.build_opener(urllib.request.ProxyHandler({}), NoRedirect())


def request(url, data=None, headers=None, timeout=5):
    req = urllib.request.Request(url, data=data, headers=headers or {})
    with HTTP.open(req, timeout=timeout) as response:
        body = response.read(16385)
        if not 200 <= response.status < 300 or len(body) > 16384:
            raise ValueError('Unexpected upstream response')
        return body


class ConfirmationRetry(Exception):
    """Ghost was unavailable before the confirmation POST was attempted."""


class Members:
    def __init__(self, origin, host, newsletter='', protocol='https'):
        self.base = origin.rstrip('/') + '/members/api/'
        self.newsletter = newsletter
        self.headers = {'Host': host, 'X-Forwarded-Proto': protocol,
                        'app-pragma': 'no-cache', 'x-ghost-version': '6.73'}

    def confirm(self, email, name, labels, client_ip):
        email, name = campaign_email(email, True), campaign_text(name, 191)
        headers = {**self.headers, 'X-Forwarded-For': client_ip}
        try:
            token = request(self.base + 'integrity-token/', headers=headers).decode().strip()
            if not 0 < len(token) <= 2048:
                raise ValueError('Invalid Ghost integrity token')
        except (OSError, ValueError) as error:
            raise ConfirmationRetry() from error
        payload = dict(email=email, name=name, emailType='signup', integrityToken=token, labels=labels)
        if self.newsletter:
            payload['newsletters'] = [{'name': self.newsletter}]
        url = self.base + 'send-magic-link/'
        headers['Content-Type'] = 'application/json'
        try:
            request(url, json.dumps(payload).encode(), headers)
        except HTTPError as error:
            # Ghost 6.73 rejects these newsletter names before sending a confirmation.
            with error:
                if 'newsletters' not in payload or error.code != 400:
                    raise
                try:
                    message = json.loads(error.read(16384))['errors'][0]['message']
                except (ValueError, TypeError, KeyError, IndexError):
                    message = ''
                if not isinstance(message, str) or not message.startswith(
                        ('Cannot subscribe to invalid newsletters ', 'Cannot subscribe to archived newsletters ')):
                    raise
            logging.warning('Ghost rejected LANDING_NEWSLETTER_NAME. Using Ghost signup defaults.')
            del payload['newsletters']
            request(url, json.dumps(payload).encode(), headers)




class Turnstile:
    def __init__(self, site_key='', secret=''):
        if bool(site_key) != bool(secret):
            raise ValueError('Configure both LANDING_TURNSTILE_SITE_KEY and LANDING_TURNSTILE_SECRET')
        self.site_key, self.secret = site_key or None, secret

    def verify(self, token, hostname, action, client_ip, operation):
        if not self.secret:
            return
        if not isinstance(token, str) or not token or len(token) > 2048:
            raise Invalid('Complete the verification and try again.', 403, 'turnstile')
        # Stable for concurrent copies of one request, different for a fresh challenge.
        attempt = str(uuid.uuid5(uuid.NAMESPACE_URL, f'{hostname}/{action}/{operation}/{token}'))
        payload = urlencode(dict(secret=self.secret, response=token, remoteip=client_ip,
                                 idempotency_key=attempt)).encode()
        try:
            result = json.loads(request('https://challenges.cloudflare.com/turnstile/v0/siteverify', payload))
            verified = result['success'] is True and result.get('hostname') == hostname and result.get('action') == action
        except (OSError, ValueError, TypeError, KeyError):
            raise Invalid('Verification is temporarily unavailable.', 503, 'turnstile_unavailable') from None
        if not verified:
            raise Invalid('Complete the verification and try again.', 403, 'turnstile')


def address(value):
    ip = ipaddress.ip_address(value)
    if isinstance(ip, ipaddress.IPv6Address):
        if ip.scope_id:
            raise ValueError('Scoped address')
        return ip.ipv4_mapped or ip
    return ip


class CampaignProxy:
    def __init__(self, hostname='', *, local=False):
        self.hostname = hostname
        self.local = local

    @property
    def configured(self):
        return bool(self.hostname) or self.local

    def client(self, peer, headers):
        try:
            peer = address(peer)
            if self.local and peer.is_loopback:
                return str(peer)
            if not self.hostname:
                raise ValueError('Proxy not configured')
            # The proxy overwrites the forwarding header. Verify the peer
            # against the private Docker service name even after a restart.
            addresses = {
                address(result[4][0])
                for result in socket.getaddrinfo(self.hostname, None, type=socket.SOCK_STREAM)
            }
            forwarded = headers.get_all('X-Forwarded-For', [])
            if peer not in addresses or len(forwarded) != 1:
                raise ValueError('Untrusted peer or ambiguous address')
            return str(address(forwarded[0]))
        except (ValueError, OSError):
            raise Invalid('Request did not come through a trusted site proxy.', 403, 'proxy') from None


def networks(value):
    return tuple(ipaddress.ip_network(part.strip()) for part in value.split(',') if part.strip())


class EdgeCampaignProxy:
    def __init__(self, nginx='', traefik='', cloudflare='', *, local=False):
        self.nginx = tuple(address(part.strip()) for part in nginx.split(',') if part.strip())
        self.traefik = tuple(address(part.strip()) for part in traefik.split(',') if part.strip())
        self.cloudflare = networks(cloudflare)
        self.local = local

    @property
    def configured(self):
        return self.local or bool(self.nginx and self.traefik and self.cloudflare)

    def client(self, peer, headers):
        try:
            peer = address(peer)
            if self.local and peer.is_loopback:
                return str(peer)
            if peer not in self.nginx:
                raise ValueError('Untrusted peer')
            # Verify both proxy hops. Values before the verified hops can be visitor-controlled.
            forwarded = headers.get_all('X-Forwarded-For', [])
            connecting = headers.get_all('CF-Connecting-IP', [])
            if len(forwarded) != 1 or len(connecting) != 1:
                raise ValueError('Ambiguous proxy headers')
            chain = forwarded[0].rsplit(',', 2)
            if len(chain) < 2 or address(chain[-1].strip()) not in self.traefik:
                raise ValueError('Untrusted Traefik peer')
            edge = address(chain[-2].strip())
            if not any(edge in network for network in self.cloudflare):
                raise ValueError('Untrusted Cloudflare peer')
            return str(address(connecting[0].strip()))
        except ValueError:
            raise Invalid('Request did not come through a trusted site proxy.', 403, 'proxy') from None


def network_bucket(ip):
    prefix = 64 if address(ip).version == 6 else 32
    return str(ipaddress.ip_network(f'{ip}/{prefix}', strict=False))
