import { useRef, useState } from 'react';

export const BETA_VERSION = '0.1.0-beta.32';
export default function BetaGuide({ context, onProblem }: { context: string; onProblem:(description:string)=>string }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [description, setDescription] = useState('');
  const [notice, setNotice] = useState('');
  const feedback = () => {
    const text = `棒球战术推演板 · 首轮内测反馈\n版本：${BETA_VERSION}\n时间：${new Date().toISOString()}\n浏览器：${navigator.userAgent}\n屏幕：${innerWidth} × ${innerHeight}\n局面：${context}\n\n${description.trim() || '请补充：操作步骤、预期结果、实际结果。'}\n\n请同时附上截图；可复现的问题请在“复盘”导出 JSON，将两个文件发给组织内测的人。此文件没有自动提交。\n`;
    const url = URL.createObjectURL(new Blob([text], { type: 'text/plain;charset=utf-8' }));
    const a = document.createElement('a'); a.href = url; a.download = `棒球内测反馈-${BETA_VERSION}-${Date.now()}.txt`; a.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
    setNotice('反馈文件已生成，请连同截图或局面 JSON 发给组织者；不会自动提交。');
  };
  return <>
    <button className="tt-beta-open" type="button" onClick={() => dialog.current?.showModal()}>内测 beta.32 · 指引</button>
    <dialog ref={dialog} className="tt-beta-dialog" aria-labelledby="tt-beta-title">
      <div className="tt-beta-heading"><h2 id="tt-beta-title">首次内测指引</h2><button type="button" autoFocus onClick={() => dialog.current?.close()}>关闭</button></div>
      <p className="tt-beta-version">版本 {BETA_VERSION} · 2026-12-04</p>
      <p>这次先体验操作是否顺手、推演是否符合预期。数值是训练预设，接球由你确认；启用规则辅助时可自动判定部分出局。“准备”中有六个训练案例。</p>
      <h3>用 10 分钟走一遍</h3>
      <ol>
        <li>准备：选择打者“一垒停”或“连续二垒”，调整出局数、站位或出球参数。</li>
        <li>开始后自动播放；出现接球机会或关键事件时自动暂停，选择“接住”或“漏接”。需要细看时用底栏“暂停”。</li>
        <li>持球后选择目标垒和接球队员，点“开始传球”；需要接应时先选接应队员。每段接稳后暂停。</li>
        <li>暂停时调整跑者即转为手动；点“恢复自动”交回系统。必要时人工确认出局。点“重演本局”再试一个选择，原推演会保留。</li>
        <li>在“复盘”命名保存，刷新并重新打开；再导出 JSON 备份或发给教练。</li>
      </ol>
      <h3>存档与离线</h3>
      <p>存档只在当前设备和浏览器，不会自动同步给教练。换设备、换网址或清除网站数据前先导出 JSON。</p>
      <p>首次联网打开，等待“离线：已缓存”后再断网使用。手机建议用 Safari 或 Chrome 打开，不用聊天软件内置浏览器。真机兼容性也是本轮测试内容。</p>
      <h3>遇到问题怎么反馈</h3>
      <p>填写操作步骤后点“导出问题包”，自动包含当前局面、参数、版本和操作记录，可作为存档导入复现。包含情景名称，请确认后自行发给组织者；不会自动上传。</p>
      <label className="tt-beta-label" htmlFor="tt-beta-feedback">操作步骤与问题描述</label>
      <textarea id="tt-beta-feedback" value={description} onChange={e => setDescription(e.target.value)} placeholder="例如：接住球后传二垒，预期……，实际……" rows={4} maxLength={6000}/>
      <div className="tt-beta-actions"><button type="button" onClick={()=>{try{setNotice(onProblem(description));}catch(error){setNotice((error as Error).message);}}}>导出问题包</button><button type="button" onClick={feedback}>仅下载文字反馈</button><button type="button" onClick={async () => { try { await navigator.clipboard.writeText(location.origin + location.pathname); setNotice('当前网址已复制，可分享给队员。'); } catch { setNotice('无法复制，请直接复制浏览器地址栏的网址。'); } }}>复制当前网址</button></div>
      <p className="tt-beta-notice" role="status">{notice}</p>
      <p className="tt-beta-note">链接可转发，无需账号；本工具不提供多人同步操作。</p>
    </dialog>
  </>;
}
