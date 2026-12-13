---
title: "Compliance: MRC and IAB invalid traffic rules"
description: "What the MRC invalid traffic standards, the IAB/ABC spiders and bots list, TAG and the IAB Tech Lab specs ask of an ad event filter, and which part meets each."
draft: true
sidebar:
  label: Compliance
  order: 6
---

Yes, compliance shapes this system, and more than it first appears. The industry standard for invalid traffic in the US is the Media Rating Council's: the Invalid Traffic Detection and Filtration Guidelines of 2015, updated by the Standards Addendum of June 2020 and an interim memo in April 2024. Accredited measurement is audited against them, and buyers rely on that. This page says what they ask for, and which part of the [system](../overview/) meets each requirement.

This is a reading of public documents for design purposes, not legal or audit advice.

## Owner points

- Is compliance, such as IAB or any other compliance, also needed to filter out the blacklist or any sites coming from the internet?

## 1. Two kinds of invalid traffic

The MRC addendum splits invalid traffic in two, and the split maps almost exactly onto the two filters.

| | General invalid traffic (GIVT) | Sophisticated invalid traffic (SIVT) |
| --- | --- | --- |
| Found by | Routine filtering with lists or standard parameter checks | Advanced analytics, multi-point corroboration, significant human review |
| Examples in the addendum | Known invalid data centre traffic; bots, spiders and crawlers; non-browser user agents; pre-fetch and pre-render traffic; invalid placements such as 0x0 and 1x1 ads; sessions that cannot render | Automated browsing from dedicated or hijacked devices, incentivised human activity, and other activity that hides as real users |
| When it must go | Removed from monetised counts; techniques may run at any point before reporting and monetisation | May be removed downstream, later than detection; it may not be feasible in real time |
| Reported as | Totals of GIVT removed | Segregated in reporting, disclosed at the campaign total level |
| In this design | [Online filter](../online-filter/) steps 1 to 3, repeated with the newest lists by the [post filter](../post-filter/) | The post filter's batch pass |

Two details in the addendum change the design directly:

- **GIVT must be kept out of frequency capping.** The addendum lists frequency capping among the processes general invalid traffic should be excluded from where possible. That is why both filters check caps only after the general checks: a data centre impression must not use up a real user's cap.
- **Up-front blocking is not required, and it gives detection away.** The addendum warns that refusing traffic up front tends to tell the source what was detected, and that removal after the fact is less visible to it. That is why sophisticated findings are applied silently, as "not billable", and only confirmed general invalid traffic is refused before an ad is served ([feedback loop](../feedback-and-lists/)).

## 2. The lists the rules expect

| List | What it is | How it is updated | In this design |
| --- | --- | --- | --- |
| IAB/ABC International Spiders and Bots List | Known spiders and bots, submitted by their user agent strings; managed by the Alliance for Audited Media for IAB Tech Lab | Monthly; a paid 12-month subscription | Compiled into the online user agent matcher by the list service |
| Data centre IPs: the three largest hosting providers | The addendum's minimum: invalid traffic from AWS, Google and Microsoft addresses, excluding legitimate users routed through them | From the providers' published ranges, continuously maintained | List service, from the providers' files |
| TAG Data Center IP list | Address ranges where human traffic is not expected, from member data, in CIDR form | Monthly; for TAG Certified Against Fraud members, or bought separately | List service |
| Your own lists | Sources the post filter finds, with evidence | Continuous | List service. The addendum allows own lists when they are shown to be at least as effective, and encourages reporting general findings back to the industry lists |
| Blocking lists of known fraudulent sources | Sites, apps and sources identified as dangerous or fraudulent | As found | List service; matched online on the event's site or app |

On "sites coming from the internet": blocking known fraudulent sources by list is one of the general techniques the addendum names. A different check catches inventory that is not what it claims to be. IAB Tech Lab's ads.txt and app-ads.txt let a publisher declare which sellers may sell its inventory, sellers.json lets a buyer see who each seller is, and the OpenRTB SupplyChain object lists every party that handled a bid request. Those checks belong where bids are made, before the event filter, but an event from a seller the publisher never authorised is a good general rule for the online filter too.

Every list also needs exceptions. The addendum requires exception strings to avoid false positives, and it notes that the TAG list leaves out mixed data centre addresses. The list service's protected list and shadow check are this design's version of that.

## 3. Controls and disclosures

The addendum asks for more than filtering. Each requirement and where it lands:

| Requirement in the addendum | What the design does |
| --- | --- |
| Detailed written internal documentation of every detection procedure, kept current | Each rule and list entry carries its purpose and owner; the rules API and list service are the record |
| Changes authorised, tested and approved before production | Shadow evaluation and approval for rule sets and list versions; one-step rollback |
| Access to detection parameters restricted | Rules and thresholds are never exposed outside the rules API and list service; writes are authenticated and audited |
| Disclosure of GIVT removed, and SIVT at the campaign total level, with transaction detail on request | The batch pass writes disclosure totals; final verdicts keep the reason, rule and list version per event |
| Retained documentation available to auditors | Final verdicts and list and rule versions kept for the audit period |

The 2024 interim memo adds that privacy rules are hard requirements, not obstacles to engineer around, and that measurement methods must be designed within them. In this design, counts keyed by user, IP and device expire within 24 hours of the last event they count, and flags within 24 hours of being set. Stored events and final verdicts follow the platform's retention policy.

## 4. TAG Certified Against Fraud

TAG's program certifies companies that follow its anti-fraud guidelines, and its Data Center IP list is a requirement of the program. TAG's page describes, for publishers, filtering all monetisable transactions for invalid traffic by a qualified third party, which a publisher can also meet through a certified supply-side platform. Whether an in-house filter like this one counts toward certification is a question for TAG's full guidelines, not this page. Either way, the list service is where the TAG list comes in.

## 5. What is not covered

- Accreditation itself: an MRC audit looks at the whole measurement process, not one service.
- Rules outside the US, which the addendum expects to be coordinated with lists from other countries' measurement bodies.
- The bidding side's supply chain checks, beyond using their result as an online rule.

## What to do on Monday

Take the GIVT categories in section 1 and name, for each, the rule or list in your filter that covers it. Any category with no rule is a gap an auditor will find first.

## Sources

- MRC, standards and guidelines index: https://mediaratingcouncil.org/standards-and-guidelines
- MRC, Invalid Traffic Detection and Filtration Standards Addendum (June 2020): https://mediaratingcouncil.org/sites/default/files/Standards/IVT%20Addendum%20Update%20062520.pdf
- MRC, 2024 IVT Interim Updates memo: https://mediaratingcouncil.org/sites/default/files/Standards/2024_IVT_Interim_Updates_FINAL.pdf
- IAB, IAB/ABC International Spiders and Bots List: https://iab.com/guidelines/iab-abc-international-spiders-bots-list/
- TAG, anti-fraud, Certified Against Fraud and the Data Center IP list: https://www.tagtoday.net/fraud
- IAB Tech Lab, ads.txt and app-ads.txt: https://iabtechlab.com/ads-txt/
- IAB Tech Lab, sellers.json and the SupplyChain object: https://iabtechlab.com/sellers-json
