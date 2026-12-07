from email.message import Message
from unittest import TestCase
from unittest.mock import patch

from campaign_services import CampaignProxy
from validation import Invalid


class CampaignProxyTests(TestCase):
    @patch('campaign_services.socket.getaddrinfo', return_value=[(None, None, None, None, ('172.23.0.8', 0))])
    def test_only_trusted_ingress_can_supply_a_single_visitor_address(self, _lookup):
        proxy = CampaignProxy('proxy')
        headers = Message()
        headers['X-Forwarded-For'] = '203.0.113.9'
        self.assertEqual(proxy.client('172.23.0.8', headers), '203.0.113.9')
        with self.assertRaises(Invalid):
            proxy.client('172.23.0.7', headers)
        headers['X-Forwarded-For'] = '198.51.100.6'
        with self.assertRaises(Invalid):
            proxy.client('172.23.0.8', headers)
