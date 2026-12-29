import { mkdtempSync, readFileSync, writeFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
const cwd = process.cwd()
const load = (relative: string) => import(pathToFileURL(join(cwd, relative)).href)
const { mutateCsvTextDocument, parseCsvTextDocument } = await load('src/renderer/src/lib/editor/csv/csv-text-document.ts')
const { detectCsvDelimiter } = await load('src/renderer/src/lib/editor/csv/csv-delimiter-detection.ts')
const { copyCsvSelection, pasteCsvSelection } = await load('src/renderer/src/components/editor/csv/editing/clipboard/csv-cell-clipboard.ts')
type Case = {name:string, source:string, filename?:string, chosen?:string, row?:number, column?:number, endRow?:number, value:string, expectedRows:string[][]}
const cases:Case[] = [
 {name:'comma, one data row', source:'Name,Price\nTea,10', value:'Name\tType\tGroup',expectedRows:[['Name\tType\tGroup','Price'],['Tea','10']]},
 {name:'comma, multiple rows, header only', source:'Name,Price\nTea,10\nCoffee,20',value:'Name\tType\tGroup',expectedRows:[['Name\tType\tGroup','Price'],['Tea','10'],['Coffee','20']]},
 {name:'comma, multiple rows, filled range', source:'Name,Price\nTea,10\nCoffee,20',endRow:2,value:'Name\tType\tGroup',expectedRows:[['Name\tType\tGroup','Price'],['Name\tType\tGroup','10'],['Name\tType\tGroup','20']]},
 {name:'semicolon, one data row', source:'Name;Price\nTea;10',value:'Name\tType\tGroup',expectedRows:[['Name\tType\tGroup','Price'],['Tea','10']]},
 {name:'tab CSV, decimal commas', source:'Item\tPrice\nTea\t1,50\nCoffee\t2,75',column:1,value:'Price, EUR',expectedRows:[['Item','Price, EUR'],['Tea','1,50'],['Coffee','2,75']]},
 {name:'explicit TSV extension', filename:'sample.tsv', source:'Item\tPrice\nTea\t1,50\nCoffee\t2,75',column:1,value:'Price, EUR',expectedRows:[['Item','Price, EUR'],['Tea','1,50'],['Coffee','2,75']]},
 {name:'literal quotes', source:'Name,Price\nTea,10',value:'Name\t"Type"\tGroup',expectedRows:[['Name\t"Type"\tGroup','Price'],['Tea','10']]},
 {name:'review: introduced semicolon makes existing tabs win',source:'A\tB\tC,H\nx,z\nu,v',column:1,value:'H;I;J',expectedRows:[['A\tB\tC','H;I;J'],['x','z'],['u','v']]},
 {name:'review: nearby semicolon edit remains comma',source:'A\tB\tC,H\nx,z\nu,v',column:1,value:'H;I',expectedRows:[['A\tB\tC','H;I'],['x','z'],['u','v']]},
 {name:'explicit comma delimiter', source:'Name\tType\tGroup,Price\nTea,10',chosen:',',row:1,value:'Tea\tA\tB',expectedRows:[['Name\tType\tGroup','Price'],['Tea\tA\tB','10']]}
]
const temp=mkdtempSync(join(cwd,'csv-proof-'))
try {
const results = cases.map(c => {
 const path=join(temp,c.filename??'orders.csv')
 writeFileSync(path,c.source)
 const before=readFileSync(path,'utf8')
 const originalDelimiter=c.chosen??detectCsvDelimiter(path,before)
 const document=parseCsvTextDocument(before,originalDelimiter,path)
 const anchor={row:c.row??0,column:c.column??0}
 const selection={anchor, focus:{...anchor,row:c.endRow??anchor.row}}
 const sourceAnchor={row:0,column:0}
 const clip=copyCsvSelection({anchor:sourceAnchor,focus:sourceAnchor},[[c.value]],null)
 const edits=pasteCsvSelection(clip,selection,document.rows,document.columnCount,null)
 const saved=mutateCsvTextDocument(document,{kind:'cells',edits})
 writeFileSync(path,saved)
 const reopened=readFileSync(path,'utf8')
 const reopenedDelimiter=c.chosen??detectCsvDelimiter(path,reopened)
 const actualRows=parseCsvTextDocument(reopened,reopenedDelimiter,path).rows
 // Explicit and already-maintained controls should not need extra quoting.
 const pass=reopenedDelimiter===originalDelimiter && JSON.stringify(actualRows)===JSON.stringify(c.expectedRows)
 return {name:c.name,originalDelimiter,reopenedDelimiter,clipboard:clip,saved,actualRows,expectedRows:c.expectedRows,pass}
})
console.log(JSON.stringify(results,null,2))
process.exitCode=results.every(r=>r.pass)?0:1
} finally {rmSync(temp,{recursive:true,force:true})}
