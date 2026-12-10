// The fixed intersection used by the rendering audit and the source macro translator.
// Keep this small enough to audit against the standard LaTeX math preamble.
const commands = new Set(`
  alpha beta gamma delta epsilon varepsilon zeta eta theta vartheta iota kappa varkappa lambda mu
  nu xi pi varpi rho varrho sigma varsigma tau upsilon phi varphi chi psi omega
  Gamma Delta Theta Lambda Xi Pi Sigma Upsilon Phi Psi Omega
  boxed frac dfrac tfrac binom dbinom tbinom sqrt overline underline overbrace underbrace
  mathbb mathbf mathcal mathfrak mathrm mathsf mathtt mathit mathnormal bm boldsymbol
  text textrm textbf textit textsf texttt textnormal operatorname
  mathop mathord mathbin mathrel mathopen mathclose mathpunct mathinner
  left right middle big Big bigg Bigg bigl Bigl biggl Biggl bigr Bigr biggr Biggr
  langle rangle lceil rceil lfloor rfloor lvert rvert lVert rVert vert Vert lbrace rbrace
  hat widehat tilde widetilde bar vec dot ddot check breve acute grave mathring
  overrightarrow overleftarrow underset overset stackrel
  sin cos tan cot sec csc arcsin arccos arctan sinh cosh tanh coth
  varGamma varDelta varTheta varLambda varXi varPi varSigma varUpsilon varPhi varPsi varOmega
  log ln lg exp lim limsup liminf sup inf max min arg det dim gcd hom ker deg Pr mod bmod pmod
  sum prod coprod int iint iiint oint limits nolimits
  cdot times div pm mp ast star circ bullet oplus ominus otimes oslash odot
  cap cup setminus smallsetminus colon uplus sqcup sqcap wedge vee land lor
  bigcup bigcap bigvee bigwedge bigoplus bigotimes bigodot biguplus bigsqcup
  in notin ni subset supset subseteq supseteq subsetneq supsetneq
  le leq ge geq neq ne leqslant geqslant ll gg prec succ preceq succeq
  sim simeq cong approx asymp equiv propto triangleq parallel perp mid nmid not
  to gets mapsto longmapsto rightarrow leftarrow leftrightarrow
  longrightarrow longleftarrow longleftrightarrow Rightarrow Leftarrow Leftrightarrow
  Longrightarrow Longleftarrow Longleftrightarrow implies impliedby iff
  uparrow downarrow updownarrow Uparrow Downarrow Updownarrow hookrightarrow hookleftarrow xrightarrow xleftarrow
  partial nabla infty ell hbar imath jmath Re Im aleph emptyset varnothing
  forall exists nexists neg lnot top bot prime angle triangle square blacksquare
  complement wp flat natural sharp clubsuit diamondsuit heartsuit spadesuit
  ldots cdots vdots ddots dots dotsb dotsc dotso dotsm dotsi
  quad qquad enspace thinspace negthinspace medspace thickspace negmedspace negthickspace
  phantom vphantom hphantom smash substack
  displaystyle textstyle scriptstyle scriptscriptstyle
`.trim().split(/\s+/u));

const symbols = new Set(['\\', '{', '}', '|', ',', ':', ';', '!', ' ', '_', '%', '&', '#', '$']);
const environments = new Set([
  'matrix', 'pmatrix', 'bmatrix', 'Bmatrix', 'vmatrix', 'Vmatrix', 'smallmatrix',
  'cases', 'aligned', 'alignedat', 'gathered', 'split', 'array'
]);

/** TeX control words and control symbols, paired with literal environment names where present. */
export function controlSequences(value: string): RegExpStringIterator<RegExpExecArray> {
  return value.matchAll(/\\(?:((?:begin|end))\s*\{([a-zA-Z*]+)\}|([a-zA-Z]+|[^\r\n]))/gu);
}

export function standardMathControl(token: RegExpMatchArray): boolean {
  return token[1] ? environments.has(token[2]) : commands.has(token[3]) || symbols.has(token[3]);
}

export function standardMathCommand(name: string): boolean {
  return commands.has(name) || name === 'begin' || name === 'end';
}
