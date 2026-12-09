// 実Edgeで実行する統合UIのシナリオ。通信先は同梱の架空APIだけ。
module.exports = async function browserChecks(data, before, expectHidden, compareMobileUi, compareOwnPosition) {
    const results=[],posts=[];
    const check=(value,message)=>{if(!value)throw new Error(message);};
    const frames=(n=6)=>new Promise(resolve=>{function next(){if(--n<=0)resolve();else requestAnimationFrame(next);}requestAnimationFrame(next);});
    const until=async(fn,attempts=150)=>{for(let i=0;i<attempts;i++){if(fn())return;await new Promise(r=>setTimeout(r,20));}throw new Error('確認の待機時間を超えました。');};
    const finish=error=>{const node=document.createElement('script');node.id='qa-result';node.type='application/json';
        node.textContent=JSON.stringify({ok:!error,viewport:[innerWidth,innerHeight],before,results,posts,error:error?String(error.stack||error):null});document.body.appendChild(node);};
    const event=(target,type,id,x,y,kind='mouse')=>target.dispatchEvent(new PointerEvent(type,{bubbles:true,pointerId:id,button:0,clientX:x,clientY:y,pointerType:kind}));
    const click=(target,x,y)=>target.dispatchEvent(new MouseEvent('click',{bubbles:true,clientX:x,clientY:y,detail:1}));
    const tap=(target,x,y)=>{event(target,'pointerdown',1,x,y);event(document,'pointerup',1,x,y);click(target,x,y);};
    const bayPoint=(view,id)=>{const spot=view.metrics.spots.find(s=>s.id===id),rect=view.element.getBoundingClientRect();return{x:rect.left+spot.center[0]/view.metrics.width*rect.width,y:rect.top+spot.center[1]/view.metrics.height*rect.height};};
    const open=async(id)=>{await openInteractiveMap(id,data.find(l=>l.id===id).imageUrl);await until(()=>activeMapView&&activeMapView.panzoom);await frames();return activeMapView;};
    const submit=async(view,value)=>{view.searchNodes.input.value=String(value);view.searchNodes.form.requestSubmit();await until(()=>!view.searchPending);await frames();};
    const edit=(nodes,value)=>{nodes.input.value=value;nodes.input.dispatchEvent(new Event('input',{bubbles:true}));};
    const visible=node=>node.getClientRects().length>0;
    const measurePinch=async(view)=>{
        view.panzoom.zoom(8);await frames();
        const rect=view.viewport.getBoundingClientRect(), x=rect.left+rect.width/2-50, y=rect.top+rect.height/2;
        const second=(type,distance)=>event(document,type,2,x+distance,y,'touch');
        event(view.viewport,'pointerdown',1,x,y,'touch');event(view.viewport,'pointerdown',2,x+100,y,'touch');
        second('pointermove',50);const half=view.panzoom.getScale();
        second('pointermove',150);const oneAndHalf=view.panzoom.getScale();
        second('pointerup',150);event(document,'pointerup',1,x,y,'touch');await frames();
        return {half,oneAndHalf};
    };
    let statusMode='normal',resolveStatus,denyCheckin=false,statusOverride=null,statusReads=0;
    const originalFetch=window.fetch.bind(window);
    window.fetch=(url,options={})=>{
        if(options.method==='POST'){
            posts.push({url,body:JSON.parse(options.body)});
            if(denyCheckin&&url.endsWith('/parking/checkin'))return Promise.resolve(new Response(JSON.stringify({message:'確認用：別の利用者が先に登録しました。'}),{status:409,headers:{'Content-Type':'application/json'}}));
        }
        if(url.endsWith('/parking/status')){
            statusReads++;
            if(statusMode==='fail')return Promise.resolve(new Response('{}',{status:503}));
            if(statusMode==='delay')return new Promise(resolve=>resolveStatus=resolve);
            if(statusOverride)return Promise.resolve(Response.json(statusOverride));
        }
        return originalFetch(url,options);
    };
    try {
        currentUser={studentId:'map-search-browser-test',name:'表示確認用（DB未接続）'};
        parkingData=data;myParkingInfo=null;
        loginScreen.classList.add('hidden');mainSystem.classList.remove('hidden');
        if (before) refreshUI();
        else await refreshParkingData(true);
        await frames(24);
        const visibleNumbers=[...document.querySelectorAll('.btn-number')].filter(node=>node.getClientRects().length).length;
        results.push({visibleMapEntries:document.querySelectorAll('.btn-map').length,visibleNumberEntries:visibleNumbers});
        if(expectHidden&&!before)check(visibleNumbers===0,'旧番号入口が通常画面に残っています');
        if(!before)check(!document.getElementById('parkingLots').textContent.includes('暫定'),'一覧に暫定表記が残っています');
        if (!before) {
            const summaries = [...document.querySelectorAll('.lot-departures')];
            check(summaries.length === 6 && summaries.every(summary => summary.textContent.includes('直近の出庫予定') &&
                summary.textContent.includes('30分以内の出庫予定：1台') && summary.getBoundingClientRect().right <= innerWidth),
                '一覧の出庫予定が不足しているか画面外に出ています');
            check(!document.body.innerText.includes('退庫'), '利用者向け画面に退庫表記が残っています');
        }
        if (compareOwnPosition) {
            const number = 150;
            const blue = 'rgb(23, 105, 210)';
            const polygon = (view, id) => view.modal.querySelector(`#spot-${view.lotId}-${id}`);
            const fill = (view, id) => getComputedStyle(polygon(view, id)).fill;
            const shot = async name => {
                await until(() => !document.querySelector('.notification'), 200);
                await frames();
                window.__qaShot = name;
                await until(() => !window.__qaShot);
            };
            let view = await open(1);
            const usualHeight = view.viewport.clientHeight;
            if (!before) check(!visible(view.searchNodes.ownPosition), '駐車前から自分の位置ボタンが表示された');
            await processSpaceCheckin(1, number, '15:30');
            processLogout();
            check(!myParkingInfo && !activeMapView, 'ログアウト後に駐車状況が残った');
            document.getElementById('loginStudentId').value = 'map-search-browser-test';
            document.getElementById('loginPassword').value = 'Preview1234';
            await handleLogin({ preventDefault() {} });
            await until(() => myParkingInfo?.space_id === number && !activeParkingRefresh);
            view = await open(1);
            if (before) {
                check(getComputedStyle(polygon(view, number)).stroke === 'rgb(241, 196, 15)', '改善前の黄枠がない');
                await shot('own-overview');
                await executeCheckout();
                finish();
                return;
            }

            const { searchNodes: nodes } = view;
            check(fill(view, number) === blue && getComputedStyle(polygon(view, number)).stroke === blue,
                '自分の枠の塗りつぶしと外周が青く表示されない');
            check(fill(view, 2) === 'rgba(231, 76, 60, 0.6)' && fill(view, 149) === 'rgba(46, 204, 113, 0.4)',
                '他の枠の色が変わった');
            check(getComputedStyle(polygon(view, number).nextElementSibling).fill === 'rgb(255, 255, 255)',
                '自分の枠番号が白く表示されない');
            check(visible(nodes.ownMarker) && getComputedStyle(nodes.ownMarker).pointerEvents === 'none', '全体表示の自分の目印が不正');
            const ownButton = nodes.ownPosition.getBoundingClientRect();
            const closeButton = view.modal.querySelector('.map-close').getBoundingClientRect();
            check(visible(nodes.ownPosition) && ownButton.left >= 0 && ownButton.right <= innerWidth &&
                ownButton.height >= 44 && nodes.input.getBoundingClientRect().width >= 76, '駐車中の入力欄・ボタンが見切れた');
            if (innerWidth >= 769) {
                check(nodes.submit.getBoundingClientRect().right < ownButton.left && ownButton.right < closeButton.left &&
                    Math.abs(ownButton.top - closeButton.top) < 1, 'ヘッダーの操作順が不正');
            }
            check(view.viewport.clientHeight >= usualHeight - 48, '自分の位置ボタンで地図表示が狭くなりすぎた');
            const parkedMapHeight = view.viewport.clientHeight;
            await shot('own-overview');

            const postCount = posts.length;
            nodes.ownPosition.click();
            await until(() => view.mode === 'selection' && !view.busy);
            await frames();
            const point = bayPoint(view, number), rect = view.viewport.getBoundingClientRect();
            check(Math.abs(point.x - (rect.left + rect.width / 2)) < 2 &&
                Math.abs(point.y - (rect.top + rect.height / 2)) < 2, '自分の枠が中央に表示されない');
            check(nodes.input.value === '' && !view.selectedNumber && !view.searchHighlight && !visible(nodes.result) &&
                !visible(nodes.marker), '自分の位置を表示すると検索の表示が出る');
            const label = polygon(view, number).nextElementSibling;
            const numberPixels = parseFloat(getComputedStyle(label).fontSize) * view.element.getBoundingClientRect().height / 100;
            check(numberPixels >= 13, '拡大後の番号が読めない');
            check(posts.length === postCount && document.getElementById('checkoutModal').style.display !== 'block',
                '位置表示から出庫処理が始まった');
            await shot('own-focus');
            view.panzoom.zoom(view.maxScale);
            await frames();
            const zoom = view.panzoom.getScale();
            nodes.ownPosition.click();
            await until(() => !view.busy);
            check(view.panzoom.getScale() === zoom, '十分な倍率から拡大や縮小が発生した');

            const refreshRect = view.refreshButton.getBoundingClientRect();
            check(refreshRect.width >= 44 && refreshRect.height >= 44 && refreshRect.right <= innerWidth, '更新ボタンが見切れた');
            const pan = view.panzoom.getPan();
            statusOverride = [{ lot_id: '1', spot_number: 149, status: 'occupied' }];
            view.refreshButton.click();
            await until(() => !view.refreshButton.disabled && fill(view, 149) === 'rgba(231, 76, 60, 0.6)');
            check(fill(view, 149) === 'rgba(231, 76, 60, 0.6)' && fill(view, number) === blue &&
                view.panzoom.getScale() === zoom && view.panzoom.getPan().x === pan.x && view.panzoom.getPan().y === pan.y &&
                !visible(nodes.result), '更新後の枠の色・表示位置が不正');
            statusOverride = null;
            await submit(view, number);
            view.modal.querySelector('[data-map-action="overview"]').click();
            await frames();
            const markersDisjoint = nodes.ownMarker.getBoundingClientRect().top >= nodes.marker.getBoundingClientRect().bottom ||
                nodes.ownMarker.getBoundingClientRect().bottom <= nodes.marker.getBoundingClientRect().top ||
                nodes.ownMarker.getBoundingClientRect().left >= nodes.marker.getBoundingClientRect().right ||
                nodes.ownMarker.getBoundingClientRect().right <= nodes.marker.getBoundingClientRect().left;
            check(visible(nodes.ownMarker) && visible(nodes.marker) && markersDisjoint, '自分と検索の目印が重なった');
            nodes.clearResult.click();
            await frames();
            check(visible(nodes.ownMarker) && !visible(nodes.marker) && fill(view, number) === blue &&
                !visible(nodes.clearResult) && !visible(nodes.clearInput), '検索解除で自分の表示が消えた');

            view = await open(2);
            check(fill(view, number) !== blue && !visible(view.searchNodes.ownMarker), '別の駐車場の同番号が自分の枠になった');
            await submit(view, number);
            const reads = statusReads;
            view.searchNodes.ownPosition.click();
            check(activeMapView === view && view.lotId === '2' && view.selectedNumber === number && statusReads === reads &&
                posts.length === postCount && document.querySelector('.notification')?.textContent.includes('第1駐車場に駐車されています'),
                '別駐車場の案内時にマップや検索結果が切り替わった');
            view = await open(1);
            view.searchNodes.ownPosition.click();
            await until(() => view.mode === 'selection' && !view.busy);
            await frames();
            const ownPoint = bayPoint(view, number);
            tap(view.viewport, ownPoint.x, ownPoint.y);
            check(document.getElementById('checkoutModal').style.display === 'block', '明示操作から出庫確認に進めない');
            document.getElementById('confirmCheckoutBtn').click();
            await until(() => !myParkingInfo && !parkingOperationPending && !activeMapView);
            view = await open(1);
            check(fill(view, number) === 'rgba(46, 204, 113, 0.4)' && !visible(view.searchNodes.ownPosition) &&
                !visible(view.searchNodes.ownMarker), '出庫後に空き表示へ戻らない');
            results.push({lot:1, number, numberPixels, zoom, ownButtonWidth:ownButton.width,
                mapHeight:usualHeight, parkedMapHeight, updated:true, checkedOut:true});
            finish();
            return;
        }
        window.__qaShot='entry';await until(()=>!window.__qaShot);
        if(before){
            if (compareMobileUi) {
                const view=await open(3); results.push({pinch:await measurePinch(view)});closeInteractiveMap();
                const lot1=await open(1);await submit(lot1,150);
                lot1.modal.querySelector('[data-map-action="overview"]').click();await frames(18);
                window.__qaShot='overview';await until(()=>!window.__qaShot);
                await submit(lot1,150);
            } else await open(3);
            await frames(24);finish();return;
        }
        for(const lot of data){
            const view=await open(lot.id),number=lot.id===3?128:lot.id===2?100:lot.id===1?150:Math.ceil(lot.capacity/2);
            const heading=view.modal.querySelector('.map-heading');
            check(heading.getAttribute('aria-label')===`${lot.name}：${lot.capacity}台` && !heading.textContent.includes('暫定'),
                'マップの見出しに正しい名称と設定台数が表示されていません');
            const nodes=view.searchNodes;
            check(!visible(nodes.clearInput)&&!visible(nodes.clearResult),'開いた直後に検索解除が表示された');
            await submit(view,'');
            check(nodes.error.textContent==='駐車枠番号を入力してください。'&&!visible(nodes.clearInput)&&!visible(nodes.clearResult),'空欄検索時の案内と解除ボタンが不正');
            for(const value of ['　 ','abc']){edit(nodes,value);check(!visible(nodes.clearInput),'数字のない入力で検索解除が表示された');}
            edit(nodes,number);
            const clearRect=nodes.clearInput.getBoundingClientRect(), inputRect=nodes.input.getBoundingClientRect();
            check(visible(nodes.clearInput)&&clearRect.right<=innerWidth&&inputRect.width>40,'数字入力時に検索解除が見切れた');
            let point=bayPoint(view,number);
            tap(view.viewport,point.x,point.y);await frames();
            check(view.mode==='selection'&&posts.length===0,'初回タップの従来動作が変化');
            resetInteractiveMapOverview(view);await frames();
            const rect=view.viewport.getBoundingClientRect(),cx=rect.left+rect.width/2,cy=rect.top+rect.height/2;
            event(view.viewport,'pointerdown',1,cx,cy);event(document,'pointermove',1,cx+30,cy);event(document,'pointerup',1,cx,cy);click(view.viewport,cx,cy);
            await frames();check(view.mode==='overview','ドラッグが枠選択になった');
            event(view.viewport,'pointerdown',1,cx-20,cy,'touch');event(view.viewport,'pointerdown',2,cx+20,cy,'touch');
            event(document,'pointermove',1,cx-35,cy,'touch');event(document,'pointermove',2,cx+35,cy,'touch');
            event(document,'pointerup',1,cx-35,cy,'touch');event(document,'pointerup',2,cx+35,cy,'touch');await frames();
            const pinch=view.panzoom.getScale();click(view.viewport,cx,cy);await frames();check(Math.abs(view.panzoom.getScale()-pinch)<.001,'ピンチ後に追加拡大');
            if(lot.id===3){
                const counts=await measurePinch(view);results.push({pinch:counts});
                const start=Math.min(8,view.maxScale);
                check(Math.abs(counts.half-start/2)<.001&&Math.abs(counts.oneAndHalf-Math.min(start*1.5,view.maxScale))<.001,'高倍率のピンチ比率が不一致');
            }
            resetInteractiveMapOverview(view);await frames();
            view.searchNodes.input.focus();await frames();check(view.mode==='overview'&&posts.length===0,'入力欄の操作で選択');
            if(lot.id===3){view.searchNodes.input.value='128';window.__qaEnter=true;
                await until(()=>view.selectedNumber===128&&!view.busy&&view.searchHighlight);await frames();}
            else await submit(view,number);
            check(view.selectedNumber===number&&view.searchHighlight,'検索対象が表示されない');
            check(posts.length===0,'検索でPOSTが発生');
            const svg=view.modal.querySelector('.map-spots-overlay');
            check(svg.firstChild===view.searchHighlight,'検索外周が元の枠より前面に重なる');
            check(view.searchNodes.result.textContent.includes(`${number}番`),'結果欄の番号が不一致');
            const original=view.modal.querySelector(`#spot-${lot.id}-${number}`),label=original.nextElementSibling;
            const matrix=label.getScreenCTM();
            const labelPixels=parseFloat(getComputedStyle(label).fontSize)*Math.hypot(matrix.c,matrix.d);
            const box=view.viewport.getBoundingClientRect(),imageBox=view.element.getBoundingClientRect();
            const centerInImage=[(box.left+box.width/2-imageBox.left)/imageBox.width*view.metrics.width,
                (box.top+box.height/2-imageBox.top)/imageBox.height*view.metrics.height];
            const centered=ParkingMapData.containsPoint(view.metrics.spots.find(s=>s.id===number).polygon,centerInImage);
            const clamped=imageBox.width<=box.width+1||imageBox.height<=box.height+1||Math.abs(imageBox.left-box.left)<1.5||
                Math.abs(imageBox.right-box.right)<1.5||Math.abs(imageBox.top-box.top)<1.5||Math.abs(imageBox.bottom-box.bottom)<1.5;
            check(centered||clamped,'検索対象の内部が中央に来ず、端補正でもない '+JSON.stringify({lot:lot.id,centerInImage,viewport:box.toJSON(),image:imageBox.toJSON(),pan:view.panzoom.getPan(),scale:view.panzoom.getScale(),fit:view.fitScale}));
            const scale=view.panzoom.getScale(),pan=view.panzoom.getPan();
            await submit(view,lot.capacity);
            check(view.panzoom.getScale()>=scale-.001,'十分な倍率で縮小された');
            check(Math.hypot(pan.x-view.panzoom.getPan().x,pan.y-view.panzoom.getPan().y)>.01,'拡大済みで別番号へ移動しない');
            check(view.searchHighlight.dataset.searchNumber===String(lot.capacity),'強調が切り替わらない');
            if(lot.id===3){
                view.searchNodes.input.focus();await frames();
                window.__qaResize={width:innerWidth,height:Math.max(300,innerHeight-200)};await until(()=>!window.__qaResize);await frames(18);
                check(view.selectedNumber===lot.capacity&&view.searchHighlight,'高さ変更で検索結果が消えた');
                window.__qaResize={restore:true};await until(()=>!window.__qaResize);await frames(18);
                view.searchNodes.input.blur();await frames();
                window.__qaResize={width:innerHeight,height:innerWidth};await until(()=>!window.__qaResize);await frames(18);
                check(view.selectedNumber===lot.capacity&&view.searchHighlight,'回転で検索結果が消えた');
                window.__qaResize={restore:true};await until(()=>!window.__qaResize);await frames(18);
            }
            view.modal.querySelector('[data-map-action="out"]').click();await frames();
            view.modal.querySelector('[data-map-action="in"]').click();await frames();
            view.viewport.dispatchEvent(new WheelEvent('wheel',{bubbles:true,cancelable:true,deltaY:-100,clientX:cx,clientY:cy}));await frames();
            const header=view.modal.querySelector('.map-header').getBoundingClientRect(),footer=view.modal.querySelector('.map-footer').getBoundingClientRect();
            const input=view.searchNodes.input.getBoundingClientRect(),close=view.modal.querySelector('.map-close').getBoundingClientRect();
            const buttons=[...view.modal.querySelectorAll('.map-controls button')].map(button=>button.getBoundingClientRect());
            const board=view.viewport.getBoundingClientRect();
            const legend=view.modal.querySelector('.map-legend').getBoundingClientRect();
            check(buttons.length===4&&buttons.every((b,i)=>b.width>=44&&b.height>=44&&b.right<=innerWidth&&b.top>=header.bottom&&b.bottom<=board.top&&
                (i===0||(b.left>=buttons[i-1].right&&b.top===buttons[0].top))),'操作ボタンが地図の外に横並びになっていない');
            check(header.top>=-1&&footer.bottom<=innerHeight+1&&view.viewport.clientHeight>80,'表示領域・凡例が見切れ');
            check(legend.left>=0&&legend.right<=innerWidth&&legend.bottom<=footer.bottom,'凡例が画面外に出た');
            check(input.right<=close.left||input.left>=close.right||input.top>=close.bottom||input.bottom<=close.top,'入力欄と閉じる部品が重なる');
            check(Math.abs(header.right-close.right-parseFloat(getComputedStyle(view.modal.querySelector('.map-header')).paddingRight))<=1,'閉じるボタンがヘッダー右端にない');
            check(close.width>=88&&close.height>=44&&view.modal.querySelector('.map-close').textContent.includes('閉じる'),'閉じるボタンの文言・操作面積が不足');
            results.push({lot:lot.id,searched:number,mode:view.mode,labelPixels,scale:view.panzoom.getScale(),mapHeight:view.viewport.clientHeight,searchAction:view.searchNodes.action.textContent});
            view.modal.querySelector('[data-map-action="overview"]').click();await frames();
            check(view.selectedNumber===lot.capacity&&view.searchHighlight&&!view.searchNodes.result.hidden&&!view.searchNodes.marker.hidden&&
                visible(nodes.clearResult)&&view.panzoom.getScale()===1&&view.mode==='overview','全体表示で検索対象・目印・検索解除が消えた');
            await submit(view,number);
            const shown=view.panzoom.getScale();
            for(let i=0;i<24;i++)view.modal.querySelector('[data-map-action="out"]').click();
            await frames();
            check(shown>1&&view.selectedNumber===number&&view.mode==='overview'&&view.panzoom.getScale()===1,'－で最小倍率にした際に検索を維持できない');
            if(lot.id===1){
                if(compareMobileUi){window.__qaShot='overview';await until(()=>!window.__qaShot);}
                await submit(view,150);
                const r=view.viewport.getBoundingClientRect(), x=r.left+r.width/2-65, y=r.top+r.height/2;
                event(view.viewport,'pointerdown',1,x,y,'touch');event(view.viewport,'pointerdown',2,x+130,y,'touch');
                event(document,'pointermove',2,x+5,y,'touch');event(document,'pointerup',2,x+5,y,'touch');event(document,'pointerup',1,x,y,'touch');
                await frames();
                check(view.panzoom.getScale()===1&&view.selectedNumber===150&&!view.searchNodes.marker.hidden,'ピンチで最小倍率にした際に検索を維持できない');
                await submit(view,150);
                view.panzoom.zoom(1.02);await frames();
                view.viewport.dispatchEvent(new WheelEvent('wheel',{bubbles:true,cancelable:true,deltaY:100,clientX:r.left+r.width/2,clientY:r.top+r.height/2}));
                await frames();
                check(view.panzoom.getScale()===1&&view.selectedNumber===150&&!view.searchNodes.marker.hidden,'ホイールで最小倍率にした際に検索を維持できない');
            }
            await submit(view,number);
            const scaleBeforeClear=view.panzoom.getScale(), modeBeforeClear=view.mode;
            view.modal.querySelector('.map-search-clear-result').click();await frames();
            check(!view.selectedNumber&&!view.searchHighlight&&view.searchNodes.result.hidden&&view.searchNodes.marker.hidden&&
                view.searchNodes.input.value===''&&!visible(nodes.clearInput)&&!visible(nodes.clearResult)&&
                view.panzoom.getScale()===scaleBeforeClear&&view.mode===modeBeforeClear&&posts.length===0,'検索解除で倍率・モードが変わったか、検索状態が残った');
            await submit(view,number);
            nodes.input.focus();await frames();
            check(visible(nodes.clearInput)&&!visible(nodes.clearResult),'検索後の入力中に検索解除が重複したか消えた');
            const editScale=view.panzoom.getScale(), editMode=view.mode, editPan=view.panzoom.getPan(), editFit=view.fitScale;
            edit(nodes,''); nodes.input.blur();await frames();
            const panAfterEdit=view.panzoom.getPan();
            check(!view.selectedNumber&&!view.searchHighlight&&nodes.result.hidden&&!visible(nodes.clearInput)&&!visible(nodes.clearResult)&&
                view.mode===editMode&&view.panzoom.getScale()===editScale&&
                Math.hypot(panAfterEdit.x/view.fitScale-editPan.x/editFit,panAfterEdit.y/view.fitScale-editPan.y/editFit)<1&&posts.length===0,
                '手動消去で検索が残ったか、地図の表示が変わった');
            view.modal.querySelector('.map-close').click();check(document.body.style.position!=='fixed','背景スクロールが復元されない');
        }
        let view=await open(2);
        let occupiedPoint = bayPoint(view, 2);
        tap(view.viewport, occupiedPoint.x, occupiedPoint.y);
        await frames();
        check(view.mode === 'selection' && view.searchNodes.result.hidden, '最初のタップが拡大以外の操作になった');
        const inspectionScale = view.panzoom.getScale();
        occupiedPoint = bayPoint(view, 2);
        tap(view.viewport, occupiedPoint.x, occupiedPoint.y);
        await until(() => view.inspectedNumber === 2 && !view.statusRefresh);
        const inspection = view.searchNodes;
        check(inspection.title.textContent === '第2駐車場 2番' && inspection.state.textContent.includes('出庫予定：') &&
            inspection.action.hidden && !view.searchHighlight && visible(inspection.clearResult) &&
            inspection.result.getBoundingClientRect().right <= innerWidth && view.panzoom.getScale() === inspectionScale && posts.length === 0,
            '使用中の枠の出庫予定表示で、検索・入出庫・見切れ・倍率の問題が発生した');
        await frames();
        window.__qaShot = 'departure';
        await until(() => !window.__qaShot);
        statusOverride = [{ lot_id: '2', spot_number: 2, status: 'occupied', departure: '14:30（予定時刻超過）' }];
        view.refreshButton.click();
        await until(() => !view.refreshButton.disabled);
        check(inspection.state.textContent.includes('予定時刻超過') && inspection.state.textContent.includes('使用中') &&
            view.panzoom.getScale() === inspectionScale, 'マップ更新で出庫予定が反映されないか、使用中の枠が空きになった');
        statusOverride = null;
        inspection.clearResult.click();
        await frames();
        check(inspection.result.hidden && view.panzoom.getScale() === inspectionScale, '情報を閉じたときに地図の倍率が変わった');
        for(const value of ['',0,-1,'1.5','100abc',206]){await submit(view,value);check(!view.searchNodes.error.hidden,'入力エラーが表示されない');check(!view.selectedNumber,'失敗時に結果が残る');}
        check(visible(view.searchNodes.clearInput),'存在しない番号で検索解除が消えた');
        const saved=view.spots;view.spots=saved.filter(s=>s.id!==100);await submit(view,100);
        check(view.searchNodes.error.textContent.includes('100番は存在しますが'),'不存在と座標不足を区別しない');view.spots=saved;
        statusMode='fail';await submit(view,100);check(view.searchNodes.error.textContent.includes('空き情報'),'通信失敗が入力エラーになった');
        statusMode='normal';await submit(view,2);check(view.searchNodes.action.hidden&&view.searchNodes.state.textContent.includes('使用中'),'使用中の枠に登録できる');
        await frames(24);window.__qaShot='occupied';await until(()=>!window.__qaShot);
        statusMode='delay';view.searchNodes.input.value='100';view.searchNodes.form.requestSubmit();await until(()=>view.searchPending);
        check(view.searchNodes.submit.disabled,'検索の二重操作を防いでいない');closeInteractiveMap();statusMode='normal';
        const next=await open(3);resolveStatus(new Response('[]',{status:200,headers:{'Content-Type':'application/json'}}));await frames(12);
        check(!next.selectedNumber&&next.searchNodes.result.hidden,'古い検索が別駐車場に反映');
        statusMode='delay';edit(next.searchNodes,'128');next.searchNodes.form.requestSubmit();await until(()=>next.searchPending);
        check(!next.searchNodes.input.readOnly,'検索処理中に入力欄を編集できない');
        edit(next.searchNodes,''); statusMode='normal';
        resolveStatus(new Response('[]',{status:200,headers:{'Content-Type':'application/json'}}));await frames(12);
        check(!next.searchPending&&!next.selectedNumber&&next.searchNodes.result.hidden&&!visible(next.searchNodes.clearInput),
            '手動消去の後に古い通信結果が反映された');
        closeInteractiveMap();
        view=await open(5);await submit(view,1);const position=view.panzoom.getPan(),scale=view.panzoom.getScale();
        view.searchNodes.action.click();check(document.getElementById('endTimeModal').style.display==='block','既存時刻入力へ進まない');
        document.getElementById('closeEndTimeModal').click();await frames();
        check(view.panzoom.getScale()===scale&&Math.hypot(view.panzoom.getPan().x-position.x,view.panzoom.getPan().y-position.y)<.01,'キャンセルで拡大位置が変化');
        view.searchNodes.action.click();document.getElementById('endTimeInput').value='15:30';document.getElementById('endTimeSubmitBtn').click();
        await until(()=>myParkingInfo&&!parkingOperationPending&&!activeMapView);
        check(myParkingInfo.estimated_end_time==='15:30','共通登録の予定時刻が不一致');
        view=await open(5);await submit(view,1);check(view.searchNodes.state.textContent.includes('自分の駐車枠'),'自分の枠の状態が不正');
        check(getComputedStyle(view.modal.querySelector('#spot-5-1')).fill==='rgb(23, 105, 210)','自分の青い塗りつぶしが消えた');
        await frames(24);window.__qaShot='own';await until(()=>!window.__qaShot);
        view.searchNodes.action.click();check(document.getElementById('checkoutModal').style.display==='block','共通出庫確認へ進まない');
        document.getElementById('cancelCheckoutBtn').click();check(activeMapView===view,'出庫キャンセルでマップが閉じた');
        view.searchNodes.action.click();document.getElementById('confirmCheckoutBtn').click();await until(()=>!myParkingInfo&&!parkingOperationPending&&!activeMapView);
        denyCheckin=true;view=await open(5);await submit(view,3);view.searchNodes.action.click();document.getElementById('endTimeInput').value='16:00';document.getElementById('endTimeSubmitBtn').click();
        await until(()=>!parkingOperationPending);await frames();check(!myParkingInfo&&document.getElementById('endTimeModal').style.display==='block','登録拒否が成功扱いされた');
        document.getElementById('closeEndTimeModal').click();closeInteractiveMap();denyCheckin=false;
        await showLotDetail(5);document.getElementById('parkingMap').children[3].click();check(document.getElementById('endTimeModal').style.display==='block','旧番号一覧の内部処理が壊れた');
        closeEndTimeModal();closeDetailModal();
        results.push({inlineErrors:true,staleResultRejected:true,sharedCheckin:true,sharedCheckout:true,serverRejectionHandled:true,legacyNumberListRetained:true});
        document.querySelectorAll('.notification').forEach(node=>node.remove());
        view=await open(compareMobileUi?1:3);await submit(view,compareMobileUi?150:128);await frames(24);finish();
    }catch(error){finish(error);}
};
