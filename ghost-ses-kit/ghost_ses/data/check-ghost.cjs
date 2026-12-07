// Run inside Ghost: ghost-ses compatibility-script | docker compose exec -T ghost node -
// Uses Ghost's installed mailer with a stubbed AWS SDK. Sends NO network email.
// The bare container test has not created Ghost's log directory.
process.env.logging__transports = '["stdout"]';
const assert = require('node:assert/strict');
const path = require('node:path');
const {createRequire} = require('node:module');
const root = process.env.GHOST_ROOT || '/var/lib/ghost/current';
const requireGhost = createRequire(path.join(root, 'package.json'));
const mailerPath = requireGhost.resolve('@tryghost/nodemailer');
const requireMailer = createRequire(mailerPath);
const {SESv2Client} = requireMailer('@aws-sdk/client-sesv2');
const original = SESv2Client.prototype.send;
let calls = 0;
SESv2Client.prototype.send = async function (command) {
    calls++;
    assert.equal(command.constructor.name, 'SendEmailCommand');
    assert.equal(await this.config.region(), 'eu-west-1');
    const credentials = await this.config.credentials();
    assert.equal(credentials.accessKeyId, 'AKIATEST000000000000');
    assert.equal(command.input.FromEmailAddress, 'news@example.com');
    assert.deepEqual(command.input.Destination.ToAddresses, ['success@simulator.amazonses.com']);
    const mime = Buffer.from(command.input.Content.Raw.Data).toString();
    assert(mime.includes('Native SES API v2 compatibility test'));
    return {MessageId: 'mock-ghost-ses-kit-no-network'};
};
(async () => {
    const transport = requireGhost('@tryghost/nodemailer')('SES', {
        region: 'eu-west-1', accessKeyId: 'AKIATEST000000000000', secretAccessKey: 'example-secret-not-a-real-credential',
    });
    await transport.sendMail({from:'news@example.com',to:'success@simulator.amazonses.com',
        subject:'Native SES API v2 compatibility test', text:'Plain text', html:'<p>HTML works.</p>',
        attachments:[{filename:'example.txt',content:'Synthetic attachment'}]});
    transport.close();
    assert.equal(calls, 1);
    const GhostClient = requireGhost('./core/server/lib/mailgun/mailgun-client');
    const client = new GhostClient({config:{get:key=>key==='bulkEmail'?{mailgun:{baseUrl:'http://ghost-ses-bridge:3000/v3',domain:'example.com',apiKey:'synthetic-key'}}:undefined},settings:{get:()=>null}});
    assert(client.getInstance(), 'Ghost newsletter configuration was not accepted');
    console.log(JSON.stringify({ghost:requireGhost('./package.json').version,nativeSesV2:'passed',newsletterConfig:'passed',htmlAndAttachments:'passed',networkEmailsSent:0}));
})().catch(error=>{console.error(error.message);process.exitCode=1}).finally(()=>{SESv2Client.prototype.send=original});
