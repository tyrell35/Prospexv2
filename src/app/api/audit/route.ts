import { NextRequest, NextResponse } from 'next/server';

import { supabaseAdmin as supabase } from "@/lib/supabase-admin";
import { authOr401 } from "@/lib/api-auth";
import { enforceRateLimit } from '@/lib/rate-limit';
import { calculateAuditScore, pagespeedScoreFromPayload, type AuditChecks } from '@/lib/audit-score';
import { calculateLeadScore } from '@/lib/scoring';

function getKey(envKey: string): string {
  return process.env[envKey] || '';
}

async function crawlWebsite(url: string): Promise<string> {
  const apiKey = getKey('FIRECRAWL_API_KEY');
  if (!apiKey) throw new Error('Firecrawl API key not configured');

  const response = await fetch('https://api.firecrawl.dev/v1/scrape', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'Authorization': `Bearer ${apiKey}`,
    },
    body: JSON.stringify({
      url,
      formats: ['html'],
      onlyMainContent: false,
    }),
    signal: AbortSignal.timeout(20000),
  });

  if (!response.ok) {
    throw new Error(`Firecrawl error: ${response.status}`);
  }

  const data = await response.json();
  return data?.data?.html || '';
}

async function getPageSpeedScores(url: string): Promise<{ mobile: number | null; speed: number | null }> {
  const read = async (strategy: 'mobile' | 'desktop'): Promise<number | null> => {
    try {
      const res = await fetch(
        `https://www.googleapis.com/pagespeedonline/v5/runPagespeed?url=${encodeURIComponent(url)}&strategy=${strategy}&category=performance`,
        { signal: AbortSignal.timeout(20000) },
      );
      if (!res.ok) return null;
      const data = await res.json().catch(() => null);
      return pagespeedScoreFromPayload(data);
    } catch (err) {
      console.error('PageSpeed error:', err);
      return null;
    }
  };

  const [mobile, speed] = await Promise.all([read('mobile'), read('desktop')]);
  return { mobile, speed };
}

function analyzeHTML(html: string) {
  const lower = html.toLowerCase();

  return {
    has_social_media: /facebook\.com|instagram\.com|linkedin\.com|twitter\.com|x\.com/.test(lower),
    has_click_to_call: /tel:/.test(lower),
    has_video: /youtube\.com|vimeo\.com|<video/.test(lower),
    has_chatbot: /intercom|drift|tidio|livechat|tawk\.to|crisp\.chat|hubspot.*chat|zendesk.*chat/.test(lower),
    has_booking: /calendly|acuity|fresha|booksy|booking|schedulicity|vagaro|mindbody|setmore|appointy/.test(lower),
    has_meta_description: /<meta[^>]*name=["']description["'][^>]*content=["'][^"']+["']/.test(lower),
    has_h1: /<h1[\s>]/.test(lower),
    has_analytics: /google-analytics|googletagmanager|gtag|ga\.js|analytics\.js|gtm\.js/.test(lower),
    has_schema: /application\/ld\+json|itemtype=.*schema\.org/.test(lower),
  };
}

export async function POST(request: NextRequest) {
  const _auth = await authOr401(); if (_auth instanceof Response) return _auth;
  const limited = await enforceRateLimit(request, 20);
  if (!limited.success) return NextResponse.json({ error: 'Rate limit exceeded' }, { status: 429 });
  let parsedLeadId: string | null = null;
  try {
    const { leadId } = await request.json();
    parsedLeadId = leadId;
    if (!leadId) {
      return NextResponse.json({ error: 'leadId is required' }, { status: 400 });
    }

    const { data: lead, error: leadError } = await supabase
      .from('leads')
      .select('*')
      .eq('id', leadId)
      .single();

    if (leadError || !lead) {
      return NextResponse.json({ error: 'Lead not found' }, { status: 404 });
    }

    if (!lead.website) {
      return NextResponse.json({ error: 'Lead has no website to audit' }, { status: 400 });
    }

    await supabase.from('leads').update({ audit_status: 'running' }).eq('id', leadId);

    let websiteUrl = lead.website;
    if (!websiteUrl.startsWith('http')) {
      websiteUrl = `https://${websiteUrl}`;
    }

    const ssl_check = websiteUrl.startsWith('https');

    let htmlChecks: {
      has_social_media: boolean | null;
      has_click_to_call: boolean | null;
      has_video: boolean | null;
      has_chatbot: boolean | null;
      has_booking: boolean | null;
      has_meta_description: boolean | null;
      has_h1: boolean | null;
      has_analytics: boolean | null;
      has_schema: boolean | null;
    } = {
      has_social_media: null,
      has_click_to_call: null,
      has_video: null,
      has_chatbot: null,
      has_booking: null,
      has_meta_description: null,
      has_h1: null,
      has_analytics: null,
      has_schema: null,
    };
    let crawlOk = false;

    try {
      const html = await crawlWebsite(websiteUrl);
      if (html) {
        htmlChecks = analyzeHTML(html);
        crawlOk = true;
      }
    } catch (err) {
      console.error('Crawl failed:', err);
    }

    const { mobile, speed } = await getPageSpeedScores(websiteUrl);

    const auditData: AuditChecks & { overall_score: number | null; crawl_ok: boolean } = {
      ssl_check,
      mobile_score: mobile,
      speed_score: speed,
      ...htmlChecks,
      overall_score: null,
      crawl_ok: crawlOk,
    };

    // Failed crawl / PageSpeed stay unmeasured. Do not invent a 0 speed or a
    // 65-point HTML wipeout when Firecrawl never returned a page.
    auditData.overall_score = crawlOk || mobile != null || speed != null
      ? calculateAuditScore(auditData)
      : calculateAuditScore({ ssl_check });

    await supabase.from('audits').insert({
      lead_id: leadId,
      ssl_check: auditData.ssl_check,
      mobile_score: auditData.mobile_score,
      speed_score: auditData.speed_score,
      has_social_media: auditData.has_social_media,
      has_click_to_call: auditData.has_click_to_call,
      has_video: auditData.has_video,
      has_chatbot: auditData.has_chatbot,
      has_booking: auditData.has_booking,
      has_meta_description: auditData.has_meta_description,
      has_h1: auditData.has_h1,
      has_analytics: auditData.has_analytics,
      has_schema: auditData.has_schema,
      overall_score: auditData.overall_score,
      raw_data: auditData,
    });

    const scoreResult = calculateLeadScore({
      email: lead.email,
      phone: lead.phone,
      website: lead.website,
      instagram_url: lead.instagram_url,
      google_rating: lead.google_rating,
      google_review_count: lead.google_review_count,
      audit_score: auditData.overall_score,
      business_name: lead.business_name,
      niche: lead.niche,
      ad_activity: lead.ad_activity,
    });

    await supabase.from('leads').update({
      audit_status: crawlOk || auditData.overall_score != null ? 'complete' : 'error',
      audit_score: auditData.overall_score,
      audit_data: auditData,
      lead_score: scoreResult.total,
      lead_grade: scoreResult.grade,
      lead_priority: scoreResult.priority,
      updated_at: new Date().toISOString(),
    }).eq('id', leadId);

    await supabase.from('activity_log').insert({
      action_type: 'audit',
      description: `Audited ${lead.business_name} — Score: ${auditData.overall_score ?? 'unmeasured'}/100`,
      lead_id: leadId,
    });

    return NextResponse.json({
      success: true,
      auditData,
      leadScore: scoreResult.total,
      grade: scoreResult.grade,
      priority: scoreResult.priority,
    });
  } catch (err: any) {
    console.error('Audit error:', err);
    if (parsedLeadId) {
      try {
        await supabase.from('leads').update({ audit_status: 'error' }).eq('id', parsedLeadId);
      } catch { /* ignore cleanup errors */ }
    }
    return NextResponse.json({ error: err.message || 'Audit failed' }, { status: 500 });
  }
}
