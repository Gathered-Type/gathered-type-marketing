"""One CloudFormation stack. No secrets or access keys appear in its outputs."""

import json


def template():
    ref = lambda name: {"Ref": name}
    get = lambda name, attribute: {"Fn::GetAtt": [name, attribute]}
    sub = lambda value: {"Fn::Sub": value}
    tag = [{"Key": "GhostSesKit", "Value": "1"}]
    resources = {}
    for kind in ("Send", "Events"):
        resources[kind + "DeadLetters"] = {
            "Type": "AWS::SQS::Queue",
            "DeletionPolicy": "Retain",
            "UpdateReplacePolicy": "Retain",
            "Properties": {
                "QueueName": sub("${AWS::StackName}-" + kind.lower() + "-dead"),
                "SqsManagedSseEnabled": True,
                "MessageRetentionPeriod": 1209600,
                "Tags": tag,
            },
        }
        resources[kind + "Queue"] = {
            "Type": "AWS::SQS::Queue",
            "DeletionPolicy": "Retain",
            "UpdateReplacePolicy": "Retain",
            "Properties": {
                "QueueName": sub("${AWS::StackName}-" + kind.lower()),
                "SqsManagedSseEnabled": True,
                "VisibilityTimeout": 3600 if kind == "Send" else 300,
                "ReceiveMessageWaitTimeSeconds": 20,
                "MessageRetentionPeriod": 1209600,
                "RedrivePolicy": {
                    "deadLetterTargetArn": get(kind + "DeadLetters", "Arn"),
                    "maxReceiveCount": 5,
                },
                "Tags": tag,
            },
        }
    resources["FeedbackTopic"] = {
        "Type": "AWS::SNS::Topic",
        "Properties": {"TopicName": sub("${AWS::StackName}-events"), "Tags": tag},
    }
    resources["TopicPolicy"] = {
        "Type": "AWS::SNS::TopicPolicy",
        "Properties": {
            "Topics": [ref("FeedbackTopic")],
            "PolicyDocument": {
                "Version": "2012-10-17",
                "Statement": [
                    {
                        "Sid": "AllowOnlyThisSesConfiguration",
                        "Effect": "Allow",
                        "Principal": {"Service": "ses.amazonaws.com"},
                        "Action": "sns:Publish",
                        "Resource": ref("FeedbackTopic"),
                        "Condition": {
                            "StringEquals": {
                                "AWS:SourceAccount": ref("AWS::AccountId")
                            },
                            "ArnEquals": {
                                "AWS:SourceArn": sub(
                                    "arn:${AWS::Partition}:ses:${AWS::Region}:${AWS::AccountId}:configuration-set/${AWS::StackName}"
                                )
                            },
                        },
                    }
                ],
            },
        },
    }
    resources["EventsQueuePolicy"] = {
        "Type": "AWS::SQS::QueuePolicy",
        "Properties": {
            "Queues": [ref("EventsQueue")],
            "PolicyDocument": {
                "Version": "2012-10-17",
                "Statement": [
                    {
                        "Sid": "AllowOnlyFeedbackTopic",
                        "Effect": "Allow",
                        "Principal": {"Service": "sns.amazonaws.com"},
                        "Action": "sqs:SendMessage",
                        "Resource": get("EventsQueue", "Arn"),
                        "Condition": {
                            "ArnEquals": {"aws:SourceArn": ref("FeedbackTopic")},
                            "StringEquals": {
                                "aws:SourceAccount": ref("AWS::AccountId")
                            },
                        },
                    }
                ],
            },
        },
    }
    resources["Subscription"] = {
        "Type": "AWS::SNS::Subscription",
        "DependsOn": "EventsQueuePolicy",
        "Properties": {
            "Protocol": "sqs",
            "TopicArn": ref("FeedbackTopic"),
            "Endpoint": get("EventsQueue", "Arn"),
            "RawMessageDelivery": False,
        },  # Upstream expects the SNS JSON envelope.
    }
    resources["ConfigurationSet"] = {
        "Type": "AWS::SES::ConfigurationSet",
        "Properties": {
            "Name": ref("AWS::StackName"),
            "SuppressionOptions": {"SuppressedReasons": ["BOUNCE", "COMPLAINT"]},
        },
    }
    resources["EventDestination"] = {
        "Type": "AWS::SES::ConfigurationSetEventDestination",
        "DependsOn": ["TopicPolicy", "Subscription"],
        "Properties": {
            "ConfigurationSetName": ref("ConfigurationSet"),
            "EventDestination": {
                "Name": "ghost-feedback",
                "Enabled": True,
                "MatchingEventTypes": [
                    "send",
                    "delivery",
                    "bounce",
                    "complaint",
                    "reject",
                    "deliveryDelay",
                    "open",
                ],
                "SnsDestination": {"TopicARN": ref("FeedbackTopic")},
            },
        },
    }
    identity = sub(
        "arn:${AWS::Partition}:ses:${AWS::Region}:${AWS::AccountId}:identity/${Domain}"
    )
    configuration = sub(
        "arn:${AWS::Partition}:ses:${AWS::Region}:${AWS::AccountId}:configuration-set/${AWS::StackName}"
    )
    resources["RuntimeUser"] = {
        "Type": "AWS::IAM::User",
        "DeletionPolicy": "Retain",
        "UpdateReplacePolicy": "Retain",
        "Properties": {
            "UserName": sub("${AWS::StackName}-${AWS::Region}-runtime"),
            "Tags": tag,
            "Policies": [
                {
                    "PolicyName": "GhostSesRuntime",
                    "PolicyDocument": {
                        "Version": "2012-10-17",
                        "Statement": [
                            {
                                "Sid": "NewsletterSend",
                                "Effect": "Allow",
                                # Ghost's native SES v2 mailer submits Content.Raw.
                                # AWS authorizes that content as SendRawEmail even
                                # though the SDK command is v2 SendEmailCommand.
                                "Action": [
                                    "ses:SendEmail",
                                    "ses:SendBulkEmail",
                                    "ses:SendRawEmail",
                                ],
                                "Resource": [identity, configuration],
                                "Condition": {
                                    "StringLike": {
                                        "ses:FromAddress": [
                                            sub("*@${Domain}"),
                                            sub("*@*.${Domain}"),
                                        ]
                                    }
                                },
                            },
                            {
                                "Sid": "QueueWorkers",
                                "Effect": "Allow",
                                "Action": [
                                    "sqs:SendMessage",
                                    "sqs:ReceiveMessage",
                                    "sqs:DeleteMessage",
                                    "sqs:GetQueueAttributes",
                                ],
                                "Resource": [
                                    get("SendQueue", "Arn"),
                                    get("EventsQueue", "Arn"),
                                ],
                            },
                            {
                                "Sid": "ReadAccountReadiness",
                                "Effect": "Allow",
                                "Action": ["ses:GetAccount"],
                                "Resource": "*",
                            },
                            {
                                "Sid": "ReadOwnIdentityReadiness",
                                "Effect": "Allow",
                                "Action": ["ses:GetEmailIdentity"],
                                "Resource": identity,
                            },
                        ],
                    },
                }
            ],
        },
    }
    outputs = {
        "SendQueueUrl": ref("SendQueue"),
        "EventsQueueUrl": ref("EventsQueue"),
        "SendQueueArn": get("SendQueue", "Arn"),
        "EventsQueueArn": get("EventsQueue", "Arn"),
        "SendDeadLettersUrl": ref("SendDeadLetters"),
        "EventsDeadLettersUrl": ref("EventsDeadLetters"),
        "TopicArn": ref("FeedbackTopic"),
        "ConfigurationSet": ref("ConfigurationSet"),
        "RuntimeUser": ref("RuntimeUser"),
        "RuntimeUserArn": get("RuntimeUser", "Arn"),
    }
    return {
        "AWSTemplateFormatVersion": "2010-09-09",
        "Description": "Unofficial Gathered Type SES Bridge: scoped sending and private queued feedback",
        "Parameters": {"Domain": {"Type": "String"}},
        "Resources": resources,
        "Outputs": {key: {"Value": value} for key, value in outputs.items()},
    }


def template_json():
    return json.dumps(template(), sort_keys=True)
