import test from 'node:test';
import assert from 'node:assert/strict';
import { searchTool,queryLimit,reserveQueries,ToolCallCollector,toolCallingUnsupported,extractPlannerJson } from '../src/model-tools.mjs';

test('query limit clamps to 0–20, including zero',()=>{
 assert.equal(queryLimit(0),0);assert.equal(queryLimit(10),10);
 assert.equal(queryLimit(99),20);assert.equal(queryLimit(-1),0);
 assert.equal(searchTool(1).function.parameters.properties.queries.maxItems,10);
 assert.match(searchTool(1).function.description,/Up to 1 distinct queries remain/);
});
test('model requests unique queries; server enforces remaining budget across rounds',()=>{
 const seen=new Set();
 const first=reserveQueries({queries:['Honkai Star Rail Aha','Honkai Star Rail Aha','Aha team build','Aha relics']},2,seen);
 assert.deepEqual(first.queries,['Honkai Star Rail Aha','Aha team build']);
 const next=reserveQueries(JSON.stringify({queries:['aha team BUILD','another'] }),1,seen);
 assert.deepEqual(next.queries,['another']);
 assert.deepEqual(reserveQueries({queries:['oops']},0,seen).queries,[]);
});
test('accumulates fragmented OpenAI tool calls and Ollama calls',()=>{
 const c=new ToolCallCollector();
 c.pushOpenAI([{index:0,id:'call_1',function:{name:'web_search',arguments:'{"queries":["hello '}}]);
 c.pushOpenAI([{index:0,function:{arguments:'world"]}'}}]);
 assert.deepEqual(JSON.parse(c.finish('api')[0].function.arguments).queries,['hello world']);
 const o=new ToolCallCollector();
 o.pushOllama([{function:{name:'web_search',arguments:{queries:['a']}}}]);
 assert.deepEqual(o.finish('ollama')[0].function.arguments.queries,['a']);
});
test('supports JSON planner fallback only for tool-rejection errors',()=>{
 assert.equal(toolCallingUnsupported('Tool calling not supported',400),true);
 assert.equal(toolCallingUnsupported('Invalid key',401),false);
 assert.deepEqual(extractPlannerJson('```json\n{"search":true,"queries":["Aha HSR"]}\n```').queries,['Aha HSR']);
});
