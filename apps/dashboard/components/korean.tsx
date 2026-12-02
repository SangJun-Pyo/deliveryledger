/** The Korean summary, also at the top of the README. Kept short on purpose: the site itself is in English. */
const STEPS: [string, string][] = [
  ['약속(Commit)', '결제 전에 판매자가 보낼 답의 지문(해시)을 HSK Chain에 올립니다. 이 약속이 없으면 구매 에이전트는 결제하지 않습니다.'],
  ['결제(Pay)', '구매 에이전트가 HSP로 결제합니다.'],
  ['게시(Post)', '결제 후 판매자가 답을 구매자 공개키로 암호화해 HSK Chain에 올립니다. 언제 올라왔는지는 누구나 보지만, 내용은 구매자만 읽을 수 있습니다.'],
  ['증명(Prove)', '약속과 다른 내용이면, 구매자는 개인키를 공개하지 않고 판매자의 협조 없이도 "이 게시물을 열면 이 내용이 나온다"를 증명합니다. 누구나 브라우저에서 다시 확인할 수 있습니다.'],
];

export function KoreanSummary({ real }: { real: boolean }) {
  return (
    <details lang="ko" className="card break-keep p-5">
      <summary className="cursor-pointer text-lg font-bold">한국어 요약</summary>
      <div className="mt-4 space-y-3">
        <h3 className="text-lg font-bold">DeliveryLedger: 에이전트가 돈을 낸 뒤 무엇이 전달됐는지 누구나 확인하게 하는 도구</h3>
        <p>AI 에이전트끼리 데이터를 사고팔 때, HSP는 &quot;결제가 완료됐다&quot;는 것만 증명합니다. 산 데이터를 실제로 받았는지는 아무도 증명하지 않습니다. 정상적인 재판매자와 아무것도 보내지 않은 판매자는 온체인 돈 흐름이 똑같아 보이고, 양쪽 로그는 각자의 주장일 뿐입니다.</p>
        <h4 className="font-bold">작동 방식</h4>
        <ol className="list-decimal space-y-1.5 pl-6">{STEPS.map(([t, d]) => <li key={t}><b>{t}</b>: {d}</li>)}</ol>
        <p>판정은 AI가 아니라 고정된 규칙이 내리고, 판정 이름에는 확인된 사실만 담습니다(예: 기한 내 미게시, 약속 불일치).</p>
        <p><b>증명하지 않는 것</b>: 데이터의 품질, 구매자가 실제로 읽었는지, 체인 밖 전달 여부. 증명 코드는 외부 감사를 받지 않았습니다.</p>
        {real
          ? <p><b>현재 상태</b>: T1(정상)과 T5(약속과 다른 데이터)는 HSP QA에서 Sepolia USDC로 실제 결제했습니다. T2~T4 재생과 Lab의 실시간 실행은 모의(SIMULATED) 결제이고, HSK Chain 기록은 모두 실제입니다.</p>
          : <p><b>현재 상태</b>: 결제는 모의(SIMULATED)이고, HSK Chain 기록은 모두 실제입니다.</p>}
      </div>
    </details>
  );
}
