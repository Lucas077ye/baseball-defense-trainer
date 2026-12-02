interface Props {
  onBack: () => void;
}

export default function InstructionsScreen({ onBack }: Props) {
  return (
    <div className="screen">
      <header className="screen-header">
        <button className="btn btn-ghost btn-sm" onClick={onBack}>← 返回</button>
        <h1>训练说明</h1>
      </header>

      <section className="card">
        <h2>游戏目标</h2>
        <p>
          选一个守备位置，从零出局、无人上垒开始连续防守一个半局，三出局结算。根据出局数、球数、
          垒位与随机击球事件，做出持球处理、无球跑位或喊声沟通的决策。队友按稳定分工自动行动。
        </p>
      </section>

      <section className="card">
        <h2>一次事件流程</h2>
        <ol className="flow-list">
          <li><b>投球前准备（不计时）</b>：看出局数、球数、垒位、失分与捕手口令。捕手先输入口令再对照参考；其他位置直接看捕手口令。</li>
          <li><b>投球结果</b>：坏球、看好球、挥空、界外球或界内球。界内球再生成类型、方向、深浅。</li>
          <li><b>决策（限时 5 秒）</b>：与你职责相关时给出 2～4 个选项；无关的球数事件直接显示结果。</li>
          <li><b>执行与反馈（不计时）</b>：按选择、能力、距离、时间与随机结果结算，展示发生了什么。</li>
        </ol>
      </section>

      <section className="card">
        <h2>三类决策</h2>
        <ul className="rules-list">
          <li><b>持球处理</b>：传一/二/三垒或本垒、传接力手、踩垒、触杀、拿住球。</li>
          <li><b>无球跑位</b>：补垒、进接力位、身后补位、追球、留守本垒。</li>
          <li><b>喊声沟通</b>：认领高飞球、让队友处理、提醒传球目标。</li>
        </ul>
        <p className="note">你只能选择自己位置能执行的动作；队友按分工自动完成其他动作。</p>
      </section>

      <section className="card">
        <h2>概率与时间参数（游戏设计参数，非真实统计）</h2>
        <ul className="rules-list">
          <li>高飞球在「能及时到位」时接住概率 <b>50%</b>；到不了的位置不靠抽签接住。地滚球处理 75%、平飞球 60%（另行标注）。</li>
          <li>传球：短距离（约 30 英尺内）成功率 <b>90%</b>，距离越远越低，单调递减，下限 30%。传球成功 = 准确送达并完成接应；跑者是否出局另比时间。</li>
          <li>时间：捡球/接球处理、转身出手、传球距离与球速、接应转传、跑者速度与推进、触杀额外时间，均按业余水平设定（详见 config.ts）。</li>
          <li>随机在作答后才结算；每次动作只抽一次结果，React 重渲染不重抽；记录种子可复现。</li>
        </ul>
      </section>

      <section className="card">
        <h2>已实现的核心规则</h2>
        <ul className="rules-list">
          <li>三好球、四坏球、两好球后普通界外球不再加好球。</li>
          <li>四坏球只推动被迫进垒的跑者，满垒挤回一分。</li>
          <li>接杀与漏接区分；接杀后跑者合法推进。</li>
          <li>封杀关系及其随先发生的出局而解除；触杀局面不能踩垒判出局。</li>
          <li>第三出局为封杀或打者到一垒前出局时不计分。</li>
          <li>内野高飞球按规则判打者出局（不套用 50% 接住），球仍是活球。</li>
        </ul>
      </section>

      <section className="card">
        <h2>本版排除（不在事件生成器中）</h2>
        <ul className="rules-list">
          <li>盗垒、牵制；不死三振（本版第三好球均视为被合法接住）；暴投、捕逸。</li>
          <li>触击、故意漏接、妨碍与申诉；越过围墙、本垒打、球出场地。</li>
        </ul>
        <p className="note">规则与球队战术约定分开；联网核验了「不死三振（OBR 5.05(a)(2)）」与「第三出局不计分（OBR 5.08(a)）」，其余按通行规则编号引用，未逐字核对。</p>
      </section>
    </div>
  );
}
