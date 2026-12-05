import { describe, expect, it } from 'vitest';
import { copyrightLine, LegalDeclarationError, operatorRows, privacyPolicy, retentionDaysOf, retentionText, tokushoNotice, type Operator, type PrivacyDeclaration, type TokushoDeclaration } from './index.ts';

const operator: Operator = {
  name: 'Example',
  url: 'https://www.example.com/',
  status: 'registered',
  legalName: { disclosure: 'on_request' },
  address: { disclosure: 'on_request' },
  representative: { disclosure: 'on_request' },
  email: 'hi@example.com',
};

const declaration: PrivacyDeclaration = {
  subject: 'Example のウェブサイト',
  operator,
  enactedOn: '2026-11-07',
  collected: [
    { name: 'お問い合わせの内容', method: 'お問い合わせのフォーム', purposes: ['お問い合わせへの対応'], retention: { days: 365 } },
    { name: 'メールアドレス', method: '先行登録', purposes: ['リリースのご案内'], retention: { until: 'request' } },
  ],
  services: [
    { name: 'Cloudflare Workers', provider: 'Cloudflare, Inc.', country: '米国', role: 'processor', purpose: 'サイトの配信と保存', items: ['アクセスの記録'] },
    { name: 'Turnstile', provider: 'Cloudflare, Inc.', country: '米国', role: 'transmission', purpose: '不正な送信の防止', items: ['端末と操作の情報'] },
  ],
};

describe('operatorRows', () => {
  it('請求開示の項目は定型の文、未定の項目は出さない', () => {
    expect(operatorRows(operator)).toEqual([
      { label: '運営', value: [{ url: 'https://www.example.com/', text: 'Example' }] },
      { label: '名称', value: 'ご請求があれば、電子メールで遅滞なく提供します' },
      { label: '所在地', value: 'ご請求があれば、電子メールで遅滞なく提供します' },
      { label: '代表者', value: 'ご請求があれば、電子メールで遅滞なく提供します' },
      { label: '窓口', value: [{ email: 'hi@example.com' }] },
    ]);
  });

  it('設立の準備中で正式な名称が未定なら「設立準備中」', () => {
    const rows = operatorRows({ name: 'Example', status: 'preparing', email: 'hi@example.com' });
    expect(rows).toContainEqual({ label: '名称', value: '設立準備中' });
    expect(copyrightLine(operator, 2026)).toBe('© 2026 Example');
  });
});

describe('privacyPolicy', () => {
  const doc = privacyPolicy(declaration);
  const titles = doc.articles.map((a) => a.title);

  it('外国のサービスがあれば、外国にある第三者への提供と委託の条文を出す', () => {
    expect(titles).toEqual(['取得する情報と利用目的', '保管期間', 'Cookie と外部への情報の送信', '個人情報等の第三者提供', '取扱いの委託', '外国にある第三者への提供', '個人情報等の開示', '個人情報等の訂正及び利用停止等', '安全管理措置の実施', 'お問い合わせ先', 'プライバシーポリシーの変更手続']);
    expect(doc.articles[5]!.paragraphs[0]).toContain('米国の Cloudflare, Inc.');
    expect(doc.articles[8]!.bullets).toContain('外国（米国）で個人情報等を取り扱う場合の、当該国の個人情報の保護に関する制度の把握');
  });

  it('保管期間は宣言の値から出し、削除の処理も同じ値を参照する', () => {
    expect(doc.articles[1]!.bullets).toEqual(['お問い合わせの内容: 1年間', 'メールアドレス: 利用者からの削除のお申し出まで']);
    expect(retentionDaysOf(declaration, 'お問い合わせの内容')).toBe(365);
    expect(retentionDaysOf(declaration, 'メールアドレス')).toBeUndefined();
    expect(retentionText({ days: 90 })).toBe('90日間');
    expect(retentionText({ months: 3 })).toBe('3か月間');
    expect(retentionText({ until: 'purpose' })).toBe('利用目的の達成に必要な期間');
    expect(retentionText({ days: 90, erasedOn: 'account_deletion' })).toBe('90日間（アカウントを削除したときは、削除と同時に消去する）');
    expect(retentionDaysOf({ collected: [{ name: 'ログインの記録', method: 'ログイン', purposes: ['不正の検知'], retention: { days: 90, erasedOn: 'account_deletion' } }] }, 'ログインの記録')).toBe(90);
  });

  it('外部への送信を、送信先と情報と目的で示す', () => {
    expect(doc.articles[2]!.after).toContain('Turnstile（送信先: Cloudflare, Inc.（米国））: 端末と操作の情報を、不正な送信の防止のために送信します。');
  });

  it('Cookie も外部への送信もなければ、その旨の1文', () => {
    const plain = privacyPolicy({ ...declaration, services: [] });
    expect(plain.articles.map((a) => a.title)).not.toContain('外国にある第三者への提供');
    expect(plain.articles[2]!.paragraphs).toEqual(['当サイトは、Cookie を使用していません。また、アクセスの解析や広告のために、外部のサービスへ利用者の情報を送信していません。']);
  });

  it('Cookie の目的ごとのサービスを列挙', () => {
    const withCookies = privacyPolicy({ ...declaration, services: [], cookies: { analytics: ['Cloudflare Web Analytics'], affiliate: ['A8.net'] } });
    expect(withCookies.articles[2]!.bullets).toEqual(['アクセスの解析: Cloudflare Web Analytics', 'アフィリエイトの成果の計測: A8.net']);
  });

  it('下書きは未定の項目を missing に出し、制定したのに未定があれば例外', () => {
    const draft: PrivacyDeclaration = { ...declaration, enactedOn: null, operator: { ...operator, address: undefined }, collected: [{ name: 'x', method: 'y', purposes: ['z'] }] };
    expect(privacyPolicy(draft).missing).toEqual(['operator.address', 'collected.0.retention']);
    expect(() => privacyPolicy({ ...draft, enactedOn: '2026-11-07' })).toThrow(LegalDeclarationError);
  });

  it('主語を指定すると、前文で運営者を定義し、本文の「当社」を置き換える', () => {
    const doc = privacyPolicy({ ...declaration, subject: 'Example', speaker: '当サイト' });
    expect(doc.intro[0]).toBe('Example（以下「本サイト」といいます。）の運営者（以下「当サイト」といいます。）は、本サイトの運営にあたり取得した利用者の個人情報等の取扱いについて、以下のとおりプライバシーポリシー（以下「本ポリシー」といいます。）を定めます。');
    expect(doc.articles[0]!.paragraphs[0]).toBe('当サイトは、本サイトで以下の情報を取得し、それぞれの目的で利用します。');
    expect(JSON.stringify(doc)).not.toContain('当社');
    expect(() => privacyPolicy({ ...declaration, speaker: '当サイト', subjectShort: '当サイト' })).toThrow(LegalDeclarationError);
  });

  it('窓口にフォームを指定すると、お問い合わせ先と運営者の表の窓口をフォームにする', () => {
    const contact = privacyPolicy({ ...declaration, contact: { url: '/contact' } }).articles.at(-2)!;
    expect(contact.paragraphs[0]).toEqual(['本ポリシーに関するご意見、ご質問、個人情報等の取扱いに関するお問い合わせは、', { url: '/contact', text: 'お問い合わせのフォーム' }, 'からご連絡ください。']);
    expect(contact.table?.at(-1)).toEqual({ label: '窓口', value: [{ url: '/contact', text: 'お問い合わせのフォーム' }] });
    expect(operatorRows(operator, { contact: { email: 'privacy@example.com' } }).at(-1)).toEqual({ label: '窓口', value: [{ email: 'privacy@example.com' }] });
  });

  it('閲覧の記録の条を、保管期間の直後に出す', () => {
    const doc = privacyPolicy({ ...declaration, accessLog: { items: ['閲覧したページ', '日付'], purposes: ['記事の改善'], excludes: ['IP アドレス', 'Cookie'], keepsAggregates: true } });
    expect(doc.articles[2]).toEqual({
      title: '閲覧の記録',
      paragraphs: [
        '当サイトは、閲覧の記録として、閲覧したページ、日付を取得し、記事の改善のために利用します。',
        '閲覧の記録に含めない情報: IP アドレス、Cookie',
        '当社は、閲覧の記録を、個人を特定する目的で利用しません。',
        '閲覧の記録を集計した、個人を特定できない統計（日ごとの閲覧数など）は、期間を定めずに保管することがあります。',
      ],
    });
  });

  it('外部のサービスの宣言がなければ、ユーザーデータの条を出さない', () => {
    expect(privacyPolicy({ ...declaration, connectedServices: [] })).toEqual(doc);
    expect(titles.some((t) => t.includes('ユーザーデータ'))).toBe(false);
  });

  it('外部のサービスのユーザーデータの条を、第三者提供の条の前に宣言から組み立てる', () => {
    const connected = privacyPolicy({
      ...declaration,
      connectedServices: [
        {
          name: 'Google',
          api: 'Google API',
          method: 'Example への Google アカウントの接続',
          items: ['利用者が選んだスプレッドシートのセルの値', '接続した Google アカウントのメールアドレス'],
          permission: '利用者が選んだファイルだけにアクセスできる権限（drive.file）',
          excludes: ['利用者が選んでいないファイル'],
          purposes: ['利用者が選んだ表の取り込みと公開'],
          stored: [{ name: '暗号化した認可の情報', erasedWhen: '利用者が接続を解除したとき' }],
          disconnect: ['Example の設定', [{ url: 'https://accounts.example.com/connections', text: 'Google アカウントのサードパーティのアプリとサービス' }]],
          policies: [{ name: 'Google API Services User Data Policy', url: 'https://developers.example.com/user-data-policy', limitedUse: true }],
          detailsUrl: 'https://www.example.com/google',
        },
      ],
    });
    const at = connected.articles.findIndex((a) => a.title === 'Google のユーザーデータの取扱い');
    expect(connected.articles[at + 1]!.title).toBe('個人情報等の第三者提供');
    expect(connected.articles[at]).toEqual({
      title: 'Google のユーザーデータの取扱い',
      paragraphs: [['当社は、Example への Google アカウントの接続で、Google API を通じて以下の情報を取得します（', { url: 'https://www.example.com/google', text: '連携の説明' }, '）。']],
      bullets: ['利用者が選んだスプレッドシートのセルの値', '接続した Google アカウントのメールアドレス'],
      after: [
        '当社が求める権限は、利用者が選んだファイルだけにアクセスできる権限（drive.file）に限ります。',
        '当社は、利用者が選んでいないファイルを取得しません。',
        '当社は、取得した情報を、利用者が選んだ表の取り込みと公開のためにだけ利用します。',
        '当社は、暗号化した認可の情報を保存し、利用者が接続を解除したときに消去します。',
        ['利用者は、', 'Example の設定', '、または', { url: 'https://accounts.example.com/connections', text: 'Google アカウントのサードパーティのアプリとサービス' }, 'で接続を解除できます。接続を解除したときは、当社は以後の取得を停止します。'],
        '当社は、Google のユーザーデータを、広告の配信、データの販売、信用の判断、汎用の AI のモデルの学習に利用しません。',
        '当社が Google のユーザーデータを第三者に提供するのは、利用者の同意がある場合、セキュリティの確保と法令の遵守のために必要な場合、利用目的の達成に必要な範囲で取扱いを委託する場合、合併その他の事由による事業の承継の場合に限ります。',
        '当社の従業員は、利用者の同意がある場合、セキュリティの確保と法令の遵守のために必要な場合、個人を特定できない形に集計して運営に利用する場合を除き、Google のユーザーデータを閲覧しません。',
        ['当社による Google API から受け取った情報の利用と、ほかのアプリへの移転は、Limited Use の要件を含む ', { url: 'https://developers.example.com/user-data-policy', text: 'Google API Services User Data Policy' }, ' に従います。'],
      ],
    });
  });

  it('Limited Use でないポリシー、保存しない、提供先ありの宣言', () => {
    const [article] = privacyPolicy({
      ...declaration,
      connectedServices: [{ name: 'Example', api: 'Example API', method: 'Example の接続', items: ['予定'], purposes: ['予定の表示'], stored: [], providedTo: ['X 社（予定の集計のため）'], disconnect: ['設定'], policies: [{ name: 'Example の規約' }] }],
    }).articles.filter((a) => a.title === 'Example のユーザーデータの取扱い');
    expect(article!.paragraphs).toEqual(['当社は、Example の接続で、Example API を通じて以下の情報を取得します。']);
    expect(article!.after).toEqual([
      '当社は、取得した情報を、予定の表示のためにだけ利用します。',
      '当社は、取得した情報を保存しません。',
      ['利用者は、', '設定', 'で接続を解除できます。接続を解除したときは、当社は以後の取得を停止します。'],
      '当社は、Example のユーザーデータを、X 社（予定の集計のため）に提供します。このほかに Example のユーザーデータを第三者に提供するのは、利用者の同意がある場合、セキュリティの確保と法令の遵守のために必要な場合、利用目的の達成に必要な範囲で取扱いを委託する場合、合併その他の事由による事業の承継の場合に限ります。',
      ['当社は、Example のユーザーデータを、', 'Example の規約', 'に従って取り扱います。'],
    ]);
  });

  it('改定の履歴の最新を revisedOn に', () => {
    expect(privacyPolicy({ ...declaration, revisions: [{ date: '2027-01-01', note: '外部のサービスを追加' }] }).revisedOn).toBe('2027-01-01');
  });
});

describe('tokushoNotice', () => {
  const base: TokushoDeclaration = {
    operator: { ...operator, phone: { disclosure: 'on_request' } },
    finalConfirmationScreen: false,
    price: { disclosure: 'on_request' },
    extraFees: '振込手数料はお客様の負担です',
    paymentMethods: ['クレジットカード', '銀行振込'],
    paymentTiming: 'お申し込みの確定時',
    delivery: '入金の確認後、3営業日以内',
    returns: 'サービスの性質上、提供の開始後の返金はお受けできません',
    updatedOn: '2026-11-07',
  };

  it('請求開示の項目があれば「表示の省略について」を最後に足す', () => {
    const notice = tokushoNotice(base);
    expect(notice.omitted).toBe(true);
    expect(notice.rows.at(-1)?.label).toBe('表示の省略について');
    expect(notice.rows.find((r) => r.label === '販売価格')?.value).toBe('ご請求があれば、電子メールで遅滞なく提供します');
  });

  it('すべて公開なら省略の行を出さない', () => {
    const pub = { disclosure: 'public', value: '公開の値' } as const;
    const notice = tokushoNotice({ ...base, operator: { ...base.operator, legalName: pub, address: pub, phone: pub }, price: { disclosure: 'public', value: '月額1,000円（税込）' } });
    expect(notice.omitted).toBe(false);
    expect(notice.rows.map((r) => r.label)).not.toContain('表示の省略について');
  });

  it('最終確認画面があっても、価格を公開すれば販売業者の情報は省略できる', () => {
    const notice = tokushoNotice({ ...base, finalConfirmationScreen: true, price: { disclosure: 'public', value: '1,000円' } });
    expect(notice.omitted).toBe(true);
    expect(notice.rows.find((r) => r.label === '所在地')?.value).toBe('ご請求があれば、電子メールで遅滞なく提供します');
  });

  it('必要な項目がなければ例外', () => {
    expect(() => tokushoNotice({ ...base, operator: { ...base.operator, phone: undefined } })).toThrow(/電話番号/);
  });
});
