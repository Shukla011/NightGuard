import ts from 'typescript';
import { type Case } from '../config.ts';
// The supported service is three pure functions. Positive syntax policy keeps a repair
// from invoking ambient Node APIs or altering the test runner, even inside its container.
const syntax = new Set([
  'SourceFile',
  'EndOfFileToken',
  'FunctionDeclaration',
  'ExportKeyword',
  'Identifier',
  'Parameter',
  'TypeLiteral',
  'PropertySignature',
  'ArrayType',
  'StringKeyword',
  'NumberKeyword',
  'Block',
  'VariableStatement',
  'FirstStatement',
  'VariableDeclarationList',
  'VariableDeclaration',
  'ArrowFunction',
  'EqualsGreaterThanToken',
  'ReturnStatement',
  'BinaryExpression',
  'PropertyAccessExpression',
  'CallExpression',
  'EqualsEqualsEqualsToken',
  'ExclamationEqualsEqualsToken',
  'QuestionDotToken',
  'QuestionQuestionToken',
  'NullKeyword',
  'NonNullExpression',
  'SlashToken',
  'IfStatement',
  'PrefixUnaryExpression',
  'ConditionalExpression',
  'QuestionToken',
  'ColonToken',
  'ParenthesizedExpression',
  'NumericLiteral',
  'FirstLiteralToken',
  'PlusToken',
  'MinusToken',
  'AsteriskToken',
  'PercentToken',
  'LessThanToken',
  'FirstBinaryOperator',
  'GreaterThanToken',
  'LessThanEqualsToken',
  'GreaterThanEqualsToken',
  'AmpersandAmpersandToken',
  'BarBarToken',
  'StringLiteral',
  'UndefinedKeyword',
  'TrueKeyword',
  'FalseKeyword',
  'UnionType',
  'LiteralType',
  'BooleanKeyword',
]);
const names: Record<Case, string[]> = {
  lookup: ['lookupName', 'accounts', 'account', 'entry', 'id', 'name', 'find', 'null', 'undefined'],
  pages: ['pageCount', 'total', 'size', 'Math', 'ceil', 'floor'],
  label: ['accountLabel', 'name', 'trim', 'toLowerCase'],
};
export function inspectModule(kind: Case, source: string) {
  const tree = ts.createSourceFile(kind + '.ts', source, ts.ScriptTarget.Latest, true);
  const diagnostics = (tree as ts.SourceFile & { parseDiagnostics: ts.Diagnostic[] })
    .parseDiagnostics;
  if (
    diagnostics.length ||
    tree.statements.length !== 1 ||
    !ts.isFunctionDeclaration(tree.statements[0]) ||
    tree.statements[0].name?.text !== names[kind][0]
  )
    throw Error('Unsupported sample function declaration');
  function visit(node: ts.Node) {
    if (
      !syntax.has(ts.SyntaxKind[node.kind]) ||
      (ts.isIdentifier(node) && !names[kind].includes(node.text))
    )
      throw Error(
        'Source policy rejected ' + (ts.isIdentifier(node) ? node.text : ts.SyntaxKind[node.kind]),
      );
    if (
      ts.isCallExpression(node) &&
      (!ts.isPropertyAccessExpression(node.expression) ||
        !['find', 'ceil', 'floor', 'trim', 'toLowerCase'].includes(node.expression.name.text))
    )
      throw Error('Source policy rejected a call');
    if (
      ts.isPrefixUnaryExpression(node) &&
      ![ts.SyntaxKind.ExclamationToken, ts.SyntaxKind.MinusToken].includes(node.operator)
    )
      throw Error('Source policy rejected mutation');
    ts.forEachChild(node, visit);
  }
  visit(tree);
}
