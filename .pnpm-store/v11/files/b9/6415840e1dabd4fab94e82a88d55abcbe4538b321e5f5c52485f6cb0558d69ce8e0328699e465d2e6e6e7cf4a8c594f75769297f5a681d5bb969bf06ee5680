'use strict';

var require$$4 = require('crypto');
var fs = require('fs');
var path = require('path');
var index = require('./index.js');
var diagnosticCache = require('./diagnosticCache.js');
var require$$3 = require('child_process');
var require$$0 = require('url');
require('sade');
require('util');
require('os');
require('net');
require('picocolors');
require('events');
require('node:fs');
require('node:util');
require('fs/promises');
require('@sveltejs/load-config');
require('@jridgewell/trace-mapping');
require('chokidar');
require('perf_hooks');

function _interopNamespaceDefault(e) {
    var n = Object.create(null);
    if (e) {
        Object.keys(e).forEach(function (k) {
            if (k !== 'default') {
                var d = Object.getOwnPropertyDescriptor(e, k);
                Object.defineProperty(n, k, d.get ? d : {
                    enumerable: true,
                    get: function () { return e[k]; }
                });
            }
        });
    }
    n.default = e;
    return Object.freeze(n);
}

var fs__namespace = /*#__PURE__*/_interopNamespaceDefault(fs);
var path__namespace = /*#__PURE__*/_interopNamespaceDefault(path);

var main = {};

var is = {};

var hasRequiredIs;
function requireIs () {
	if (hasRequiredIs) return is;
	hasRequiredIs = 1;
	Object.defineProperty(is, "__esModule", { value: true });
	is.thenable = is.typedArray = is.stringArray = is.array = is.func = is.error = is.number = is.string = is.boolean = void 0;
	function boolean(value) {
	    return value === true || value === false;
	}
	is.boolean = boolean;
	function string(value) {
	    return typeof value === 'string' || value instanceof String;
	}
	is.string = string;
	function number(value) {
	    return typeof value === 'number' || value instanceof Number;
	}
	is.number = number;
	function error(value) {
	    return value instanceof Error;
	}
	is.error = error;
	function func(value) {
	    return typeof value === 'function';
	}
	is.func = func;
	function array(value) {
	    return Array.isArray(value);
	}
	is.array = array;
	function stringArray(value) {
	    return array(value) && value.every(elem => string(elem));
	}
	is.stringArray = stringArray;
	function typedArray(value, check) {
	    return Array.isArray(value) && value.every(check);
	}
	is.typedArray = typedArray;
	function thenable(value) {
	    return value && func(value.then);
	}
	is.thenable = thenable;
	return is;
}

var server = {};

var uuid = {};

var hasRequiredUuid;
function requireUuid () {
	if (hasRequiredUuid) return uuid;
	hasRequiredUuid = 1;
	Object.defineProperty(uuid, "__esModule", { value: true });
	uuid.generateUuid = uuid.parse = uuid.isUUID = uuid.v4 = uuid.empty = void 0;
	class ValueUUID {
	    constructor(_value) {
	        this._value = _value;
	    }
	    asHex() {
	        return this._value;
	    }
	    equals(other) {
	        return this.asHex() === other.asHex();
	    }
	}
	class V4UUID extends ValueUUID {
	    constructor() {
	        super([
	            V4UUID._randomHex(),
	            V4UUID._randomHex(),
	            V4UUID._randomHex(),
	            V4UUID._randomHex(),
	            V4UUID._randomHex(),
	            V4UUID._randomHex(),
	            V4UUID._randomHex(),
	            V4UUID._randomHex(),
	            '-',
	            V4UUID._randomHex(),
	            V4UUID._randomHex(),
	            V4UUID._randomHex(),
	            V4UUID._randomHex(),
	            '-',
	            '4',
	            V4UUID._randomHex(),
	            V4UUID._randomHex(),
	            V4UUID._randomHex(),
	            '-',
	            V4UUID._oneOf(V4UUID._timeHighBits),
	            V4UUID._randomHex(),
	            V4UUID._randomHex(),
	            V4UUID._randomHex(),
	            '-',
	            V4UUID._randomHex(),
	            V4UUID._randomHex(),
	            V4UUID._randomHex(),
	            V4UUID._randomHex(),
	            V4UUID._randomHex(),
	            V4UUID._randomHex(),
	            V4UUID._randomHex(),
	            V4UUID._randomHex(),
	            V4UUID._randomHex(),
	            V4UUID._randomHex(),
	            V4UUID._randomHex(),
	            V4UUID._randomHex(),
	        ].join(''));
	    }
	    static _oneOf(array) {
	        return array[Math.floor(array.length * Math.random())];
	    }
	    static _randomHex() {
	        return V4UUID._oneOf(V4UUID._chars);
	    }
	}
	V4UUID._chars = ['0', '1', '2', '3', '4', '5', '6', '6', '7', '8', '9', 'a', 'b', 'c', 'd', 'e', 'f'];
	V4UUID._timeHighBits = ['8', '9', 'a', 'b'];
	uuid.empty = new ValueUUID('00000000-0000-0000-0000-000000000000');
	function v4() {
	    return new V4UUID();
	}
	uuid.v4 = v4;
	const _UUIDPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
	function isUUID(value) {
	    return _UUIDPattern.test(value);
	}
	uuid.isUUID = isUUID;
	function parse(value) {
	    if (!isUUID(value)) {
	        throw new Error('invalid uuid');
	    }
	    return new ValueUUID(value);
	}
	uuid.parse = parse;
	function generateUuid() {
	    return v4().asHex();
	}
	uuid.generateUuid = generateUuid;
	return uuid;
}

var progress = {};

var hasRequiredProgress;
function requireProgress () {
	if (hasRequiredProgress) return progress;
	hasRequiredProgress = 1;
	Object.defineProperty(progress, "__esModule", { value: true });
	progress.attachPartialResult = progress.ProgressFeature = progress.attachWorkDone = void 0;
	const vscode_languageserver_protocol_1 = index.requireMain();
	const uuid_1 = requireUuid();
	class WorkDoneProgressReporterImpl {
	    constructor(_connection, _token) {
	        this._connection = _connection;
	        this._token = _token;
	        WorkDoneProgressReporterImpl.Instances.set(this._token, this);
	    }
	    begin(title, percentage, message, cancellable) {
	        let param = {
	            kind: 'begin',
	            title,
	            percentage,
	            message,
	            cancellable
	        };
	        this._connection.sendProgress(vscode_languageserver_protocol_1.WorkDoneProgress.type, this._token, param);
	    }
	    report(arg0, arg1) {
	        let param = {
	            kind: 'report'
	        };
	        if (typeof arg0 === 'number') {
	            param.percentage = arg0;
	            if (arg1 !== undefined) {
	                param.message = arg1;
	            }
	        }
	        else {
	            param.message = arg0;
	        }
	        this._connection.sendProgress(vscode_languageserver_protocol_1.WorkDoneProgress.type, this._token, param);
	    }
	    done() {
	        WorkDoneProgressReporterImpl.Instances.delete(this._token);
	        this._connection.sendProgress(vscode_languageserver_protocol_1.WorkDoneProgress.type, this._token, { kind: 'end' });
	    }
	}
	WorkDoneProgressReporterImpl.Instances = new Map();
	class WorkDoneProgressServerReporterImpl extends WorkDoneProgressReporterImpl {
	    constructor(connection, token) {
	        super(connection, token);
	        this._source = new vscode_languageserver_protocol_1.CancellationTokenSource();
	    }
	    get token() {
	        return this._source.token;
	    }
	    done() {
	        this._source.dispose();
	        super.done();
	    }
	    cancel() {
	        this._source.cancel();
	    }
	}
	class NullProgressReporter {
	    constructor() {
	    }
	    begin() {
	    }
	    report() {
	    }
	    done() {
	    }
	}
	class NullProgressServerReporter extends NullProgressReporter {
	    constructor() {
	        super();
	        this._source = new vscode_languageserver_protocol_1.CancellationTokenSource();
	    }
	    get token() {
	        return this._source.token;
	    }
	    done() {
	        this._source.dispose();
	    }
	    cancel() {
	        this._source.cancel();
	    }
	}
	function attachWorkDone(connection, params) {
	    if (params === undefined || params.workDoneToken === undefined) {
	        return new NullProgressReporter();
	    }
	    const token = params.workDoneToken;
	    delete params.workDoneToken;
	    return new WorkDoneProgressReporterImpl(connection, token);
	}
	progress.attachWorkDone = attachWorkDone;
	const ProgressFeature = (Base) => {
	    return class extends Base {
	        constructor() {
	            super();
	            this._progressSupported = false;
	        }
	        initialize(capabilities) {
	            super.initialize(capabilities);
	            if (capabilities?.window?.workDoneProgress === true) {
	                this._progressSupported = true;
	                this.connection.onNotification(vscode_languageserver_protocol_1.WorkDoneProgressCancelNotification.type, (params) => {
	                    let progress = WorkDoneProgressReporterImpl.Instances.get(params.token);
	                    if (progress instanceof WorkDoneProgressServerReporterImpl || progress instanceof NullProgressServerReporter) {
	                        progress.cancel();
	                    }
	                });
	            }
	        }
	        attachWorkDoneProgress(token) {
	            if (token === undefined) {
	                return new NullProgressReporter();
	            }
	            else {
	                return new WorkDoneProgressReporterImpl(this.connection, token);
	            }
	        }
	        createWorkDoneProgress() {
	            if (this._progressSupported) {
	                const token = (0, uuid_1.generateUuid)();
	                return this.connection.sendRequest(vscode_languageserver_protocol_1.WorkDoneProgressCreateRequest.type, { token }).then(() => {
	                    const result = new WorkDoneProgressServerReporterImpl(this.connection, token);
	                    return result;
	                });
	            }
	            else {
	                return Promise.resolve(new NullProgressServerReporter());
	            }
	        }
	    };
	};
	progress.ProgressFeature = ProgressFeature;
	var ResultProgress;
	(function (ResultProgress) {
	    ResultProgress.type = new vscode_languageserver_protocol_1.ProgressType();
	})(ResultProgress || (ResultProgress = {}));
	class ResultProgressReporterImpl {
	    constructor(_connection, _token) {
	        this._connection = _connection;
	        this._token = _token;
	    }
	    report(data) {
	        this._connection.sendProgress(ResultProgress.type, this._token, data);
	    }
	}
	function attachPartialResult(connection, params) {
	    if (params === undefined || params.partialResultToken === undefined) {
	        return undefined;
	    }
	    const token = params.partialResultToken;
	    delete params.partialResultToken;
	    return new ResultProgressReporterImpl(connection, token);
	}
	progress.attachPartialResult = attachPartialResult;
	return progress;
}

var configuration = {};

var hasRequiredConfiguration;
function requireConfiguration () {
	if (hasRequiredConfiguration) return configuration;
	hasRequiredConfiguration = 1;
	Object.defineProperty(configuration, "__esModule", { value: true });
	configuration.ConfigurationFeature = void 0;
	const vscode_languageserver_protocol_1 = index.requireMain();
	const Is = requireIs();
	const ConfigurationFeature = (Base) => {
	    return class extends Base {
	        getConfiguration(arg) {
	            if (!arg) {
	                return this._getConfiguration({});
	            }
	            else if (Is.string(arg)) {
	                return this._getConfiguration({ section: arg });
	            }
	            else {
	                return this._getConfiguration(arg);
	            }
	        }
	        _getConfiguration(arg) {
	            let params = {
	                items: Array.isArray(arg) ? arg : [arg]
	            };
	            return this.connection.sendRequest(vscode_languageserver_protocol_1.ConfigurationRequest.type, params).then((result) => {
	                if (Array.isArray(result)) {
	                    return Array.isArray(arg) ? result : result[0];
	                }
	                else {
	                    return Array.isArray(arg) ? [] : null;
	                }
	            });
	        }
	    };
	};
	configuration.ConfigurationFeature = ConfigurationFeature;
	return configuration;
}

var workspaceFolder = {};

var hasRequiredWorkspaceFolder;
function requireWorkspaceFolder () {
	if (hasRequiredWorkspaceFolder) return workspaceFolder;
	hasRequiredWorkspaceFolder = 1;
	Object.defineProperty(workspaceFolder, "__esModule", { value: true });
	workspaceFolder.WorkspaceFoldersFeature = void 0;
	const vscode_languageserver_protocol_1 = index.requireMain();
	const WorkspaceFoldersFeature = (Base) => {
	    return class extends Base {
	        constructor() {
	            super();
	            this._notificationIsAutoRegistered = false;
	        }
	        initialize(capabilities) {
	            super.initialize(capabilities);
	            let workspaceCapabilities = capabilities.workspace;
	            if (workspaceCapabilities && workspaceCapabilities.workspaceFolders) {
	                this._onDidChangeWorkspaceFolders = new vscode_languageserver_protocol_1.Emitter();
	                this.connection.onNotification(vscode_languageserver_protocol_1.DidChangeWorkspaceFoldersNotification.type, (params) => {
	                    this._onDidChangeWorkspaceFolders.fire(params.event);
	                });
	            }
	        }
	        fillServerCapabilities(capabilities) {
	            super.fillServerCapabilities(capabilities);
	            const changeNotifications = capabilities.workspace?.workspaceFolders?.changeNotifications;
	            this._notificationIsAutoRegistered = changeNotifications === true || typeof changeNotifications === 'string';
	        }
	        getWorkspaceFolders() {
	            return this.connection.sendRequest(vscode_languageserver_protocol_1.WorkspaceFoldersRequest.type);
	        }
	        get onDidChangeWorkspaceFolders() {
	            if (!this._onDidChangeWorkspaceFolders) {
	                throw new Error('Client doesn\'t support sending workspace folder change events.');
	            }
	            if (!this._notificationIsAutoRegistered && !this._unregistration) {
	                this._unregistration = this.connection.client.register(vscode_languageserver_protocol_1.DidChangeWorkspaceFoldersNotification.type);
	            }
	            return this._onDidChangeWorkspaceFolders.event;
	        }
	    };
	};
	workspaceFolder.WorkspaceFoldersFeature = WorkspaceFoldersFeature;
	return workspaceFolder;
}

var callHierarchy = {};

var hasRequiredCallHierarchy;
function requireCallHierarchy () {
	if (hasRequiredCallHierarchy) return callHierarchy;
	hasRequiredCallHierarchy = 1;
	Object.defineProperty(callHierarchy, "__esModule", { value: true });
	callHierarchy.CallHierarchyFeature = void 0;
	const vscode_languageserver_protocol_1 = index.requireMain();
	const CallHierarchyFeature = (Base) => {
	    return class extends Base {
	        get callHierarchy() {
	            return {
	                onPrepare: (handler) => {
	                    return this.connection.onRequest(vscode_languageserver_protocol_1.CallHierarchyPrepareRequest.type, (params, cancel) => {
	                        return handler(params, cancel, this.attachWorkDoneProgress(params), undefined);
	                    });
	                },
	                onIncomingCalls: (handler) => {
	                    const type = vscode_languageserver_protocol_1.CallHierarchyIncomingCallsRequest.type;
	                    return this.connection.onRequest(type, (params, cancel) => {
	                        return handler(params, cancel, this.attachWorkDoneProgress(params), this.attachPartialResultProgress(type, params));
	                    });
	                },
	                onOutgoingCalls: (handler) => {
	                    const type = vscode_languageserver_protocol_1.CallHierarchyOutgoingCallsRequest.type;
	                    return this.connection.onRequest(type, (params, cancel) => {
	                        return handler(params, cancel, this.attachWorkDoneProgress(params), this.attachPartialResultProgress(type, params));
	                    });
	                }
	            };
	        }
	    };
	};
	callHierarchy.CallHierarchyFeature = CallHierarchyFeature;
	return callHierarchy;
}

var semanticTokens = {};

var hasRequiredSemanticTokens;
function requireSemanticTokens () {
	if (hasRequiredSemanticTokens) return semanticTokens;
	hasRequiredSemanticTokens = 1;
	Object.defineProperty(semanticTokens, "__esModule", { value: true });
	semanticTokens.SemanticTokensBuilder = semanticTokens.SemanticTokensDiff = semanticTokens.SemanticTokensFeature = void 0;
	const vscode_languageserver_protocol_1 = index.requireMain();
	const SemanticTokensFeature = (Base) => {
	    return class extends Base {
	        get semanticTokens() {
	            return {
	                refresh: () => {
	                    return this.connection.sendRequest(vscode_languageserver_protocol_1.SemanticTokensRefreshRequest.type);
	                },
	                on: (handler) => {
	                    const type = vscode_languageserver_protocol_1.SemanticTokensRequest.type;
	                    return this.connection.onRequest(type, (params, cancel) => {
	                        return handler(params, cancel, this.attachWorkDoneProgress(params), this.attachPartialResultProgress(type, params));
	                    });
	                },
	                onDelta: (handler) => {
	                    const type = vscode_languageserver_protocol_1.SemanticTokensDeltaRequest.type;
	                    return this.connection.onRequest(type, (params, cancel) => {
	                        return handler(params, cancel, this.attachWorkDoneProgress(params), this.attachPartialResultProgress(type, params));
	                    });
	                },
	                onRange: (handler) => {
	                    const type = vscode_languageserver_protocol_1.SemanticTokensRangeRequest.type;
	                    return this.connection.onRequest(type, (params, cancel) => {
	                        return handler(params, cancel, this.attachWorkDoneProgress(params), this.attachPartialResultProgress(type, params));
	                    });
	                }
	            };
	        }
	    };
	};
	semanticTokens.SemanticTokensFeature = SemanticTokensFeature;
	class SemanticTokensDiff {
	    constructor(originalSequence, modifiedSequence) {
	        this.originalSequence = originalSequence;
	        this.modifiedSequence = modifiedSequence;
	    }
	    computeDiff() {
	        const originalLength = this.originalSequence.length;
	        const modifiedLength = this.modifiedSequence.length;
	        let startIndex = 0;
	        while (startIndex < modifiedLength && startIndex < originalLength && this.originalSequence[startIndex] === this.modifiedSequence[startIndex]) {
	            startIndex++;
	        }
	        if (startIndex < modifiedLength && startIndex < originalLength) {
	            let originalEndIndex = originalLength - 1;
	            let modifiedEndIndex = modifiedLength - 1;
	            while (originalEndIndex >= startIndex && modifiedEndIndex >= startIndex && this.originalSequence[originalEndIndex] === this.modifiedSequence[modifiedEndIndex]) {
	                originalEndIndex--;
	                modifiedEndIndex--;
	            }
	            if (originalEndIndex < startIndex || modifiedEndIndex < startIndex) {
	                originalEndIndex++;
	                modifiedEndIndex++;
	            }
	            const deleteCount = originalEndIndex - startIndex + 1;
	            const newData = this.modifiedSequence.slice(startIndex, modifiedEndIndex + 1);
	            if (newData.length === 1 && newData[0] === this.originalSequence[originalEndIndex]) {
	                return [
	                    { start: startIndex, deleteCount: deleteCount - 1 }
	                ];
	            }
	            else {
	                return [
	                    { start: startIndex, deleteCount, data: newData }
	                ];
	            }
	        }
	        else if (startIndex < modifiedLength) {
	            return [
	                { start: startIndex, deleteCount: 0, data: this.modifiedSequence.slice(startIndex) }
	            ];
	        }
	        else if (startIndex < originalLength) {
	            return [
	                { start: startIndex, deleteCount: originalLength - startIndex }
	            ];
	        }
	        else {
	            return [];
	        }
	    }
	}
	semanticTokens.SemanticTokensDiff = SemanticTokensDiff;
	class SemanticTokensBuilder {
	    constructor() {
	        this._prevData = undefined;
	        this.initialize();
	    }
	    initialize() {
	        this._id = Date.now();
	        this._prevLine = 0;
	        this._prevChar = 0;
	        this._data = [];
	        this._dataLen = 0;
	    }
	    push(line, char, length, tokenType, tokenModifiers) {
	        let pushLine = line;
	        let pushChar = char;
	        if (this._dataLen > 0) {
	            pushLine -= this._prevLine;
	            if (pushLine === 0) {
	                pushChar -= this._prevChar;
	            }
	        }
	        this._data[this._dataLen++] = pushLine;
	        this._data[this._dataLen++] = pushChar;
	        this._data[this._dataLen++] = length;
	        this._data[this._dataLen++] = tokenType;
	        this._data[this._dataLen++] = tokenModifiers;
	        this._prevLine = line;
	        this._prevChar = char;
	    }
	    get id() {
	        return this._id.toString();
	    }
	    previousResult(id) {
	        if (this.id === id) {
	            this._prevData = this._data;
	        }
	        this.initialize();
	    }
	    build() {
	        this._prevData = undefined;
	        return {
	            resultId: this.id,
	            data: this._data
	        };
	    }
	    canBuildEdits() {
	        return this._prevData !== undefined;
	    }
	    buildEdits() {
	        if (this._prevData !== undefined) {
	            return {
	                resultId: this.id,
	                edits: (new SemanticTokensDiff(this._prevData, this._data)).computeDiff()
	            };
	        }
	        else {
	            return this.build();
	        }
	    }
	}
	semanticTokens.SemanticTokensBuilder = SemanticTokensBuilder;
	return semanticTokens;
}

var showDocument = {};

var hasRequiredShowDocument;
function requireShowDocument () {
	if (hasRequiredShowDocument) return showDocument;
	hasRequiredShowDocument = 1;
	Object.defineProperty(showDocument, "__esModule", { value: true });
	showDocument.ShowDocumentFeature = void 0;
	const vscode_languageserver_protocol_1 = index.requireMain();
	const ShowDocumentFeature = (Base) => {
	    return class extends Base {
	        showDocument(params) {
	            return this.connection.sendRequest(vscode_languageserver_protocol_1.ShowDocumentRequest.type, params);
	        }
	    };
	};
	showDocument.ShowDocumentFeature = ShowDocumentFeature;
	return showDocument;
}

var fileOperations = {};

var hasRequiredFileOperations;
function requireFileOperations () {
	if (hasRequiredFileOperations) return fileOperations;
	hasRequiredFileOperations = 1;
	Object.defineProperty(fileOperations, "__esModule", { value: true });
	fileOperations.FileOperationsFeature = void 0;
	const vscode_languageserver_protocol_1 = index.requireMain();
	const FileOperationsFeature = (Base) => {
	    return class extends Base {
	        onDidCreateFiles(handler) {
	            return this.connection.onNotification(vscode_languageserver_protocol_1.DidCreateFilesNotification.type, (params) => {
	                handler(params);
	            });
	        }
	        onDidRenameFiles(handler) {
	            return this.connection.onNotification(vscode_languageserver_protocol_1.DidRenameFilesNotification.type, (params) => {
	                handler(params);
	            });
	        }
	        onDidDeleteFiles(handler) {
	            return this.connection.onNotification(vscode_languageserver_protocol_1.DidDeleteFilesNotification.type, (params) => {
	                handler(params);
	            });
	        }
	        onWillCreateFiles(handler) {
	            return this.connection.onRequest(vscode_languageserver_protocol_1.WillCreateFilesRequest.type, (params, cancel) => {
	                return handler(params, cancel);
	            });
	        }
	        onWillRenameFiles(handler) {
	            return this.connection.onRequest(vscode_languageserver_protocol_1.WillRenameFilesRequest.type, (params, cancel) => {
	                return handler(params, cancel);
	            });
	        }
	        onWillDeleteFiles(handler) {
	            return this.connection.onRequest(vscode_languageserver_protocol_1.WillDeleteFilesRequest.type, (params, cancel) => {
	                return handler(params, cancel);
	            });
	        }
	    };
	};
	fileOperations.FileOperationsFeature = FileOperationsFeature;
	return fileOperations;
}

var linkedEditingRange = {};

var hasRequiredLinkedEditingRange;
function requireLinkedEditingRange () {
	if (hasRequiredLinkedEditingRange) return linkedEditingRange;
	hasRequiredLinkedEditingRange = 1;
	Object.defineProperty(linkedEditingRange, "__esModule", { value: true });
	linkedEditingRange.LinkedEditingRangeFeature = void 0;
	const vscode_languageserver_protocol_1 = index.requireMain();
	const LinkedEditingRangeFeature = (Base) => {
	    return class extends Base {
	        onLinkedEditingRange(handler) {
	            return this.connection.onRequest(vscode_languageserver_protocol_1.LinkedEditingRangeRequest.type, (params, cancel) => {
	                return handler(params, cancel, this.attachWorkDoneProgress(params), undefined);
	            });
	        }
	    };
	};
	linkedEditingRange.LinkedEditingRangeFeature = LinkedEditingRangeFeature;
	return linkedEditingRange;
}

var typeHierarchy = {};

var hasRequiredTypeHierarchy;
function requireTypeHierarchy () {
	if (hasRequiredTypeHierarchy) return typeHierarchy;
	hasRequiredTypeHierarchy = 1;
	Object.defineProperty(typeHierarchy, "__esModule", { value: true });
	typeHierarchy.TypeHierarchyFeature = void 0;
	const vscode_languageserver_protocol_1 = index.requireMain();
	const TypeHierarchyFeature = (Base) => {
	    return class extends Base {
	        get typeHierarchy() {
	            return {
	                onPrepare: (handler) => {
	                    return this.connection.onRequest(vscode_languageserver_protocol_1.TypeHierarchyPrepareRequest.type, (params, cancel) => {
	                        return handler(params, cancel, this.attachWorkDoneProgress(params), undefined);
	                    });
	                },
	                onSupertypes: (handler) => {
	                    const type = vscode_languageserver_protocol_1.TypeHierarchySupertypesRequest.type;
	                    return this.connection.onRequest(type, (params, cancel) => {
	                        return handler(params, cancel, this.attachWorkDoneProgress(params), this.attachPartialResultProgress(type, params));
	                    });
	                },
	                onSubtypes: (handler) => {
	                    const type = vscode_languageserver_protocol_1.TypeHierarchySubtypesRequest.type;
	                    return this.connection.onRequest(type, (params, cancel) => {
	                        return handler(params, cancel, this.attachWorkDoneProgress(params), this.attachPartialResultProgress(type, params));
	                    });
	                }
	            };
	        }
	    };
	};
	typeHierarchy.TypeHierarchyFeature = TypeHierarchyFeature;
	return typeHierarchy;
}

var inlineValue = {};

var hasRequiredInlineValue;
function requireInlineValue () {
	if (hasRequiredInlineValue) return inlineValue;
	hasRequiredInlineValue = 1;
	Object.defineProperty(inlineValue, "__esModule", { value: true });
	inlineValue.InlineValueFeature = void 0;
	const vscode_languageserver_protocol_1 = index.requireMain();
	const InlineValueFeature = (Base) => {
	    return class extends Base {
	        get inlineValue() {
	            return {
	                refresh: () => {
	                    return this.connection.sendRequest(vscode_languageserver_protocol_1.InlineValueRefreshRequest.type);
	                },
	                on: (handler) => {
	                    return this.connection.onRequest(vscode_languageserver_protocol_1.InlineValueRequest.type, (params, cancel) => {
	                        return handler(params, cancel, this.attachWorkDoneProgress(params));
	                    });
	                }
	            };
	        }
	    };
	};
	inlineValue.InlineValueFeature = InlineValueFeature;
	return inlineValue;
}

var inlayHint = {};

var hasRequiredInlayHint;
function requireInlayHint () {
	if (hasRequiredInlayHint) return inlayHint;
	hasRequiredInlayHint = 1;
	Object.defineProperty(inlayHint, "__esModule", { value: true });
	inlayHint.InlayHintFeature = void 0;
	const vscode_languageserver_protocol_1 = index.requireMain();
	const InlayHintFeature = (Base) => {
	    return class extends Base {
	        get inlayHint() {
	            return {
	                refresh: () => {
	                    return this.connection.sendRequest(vscode_languageserver_protocol_1.InlayHintRefreshRequest.type);
	                },
	                on: (handler) => {
	                    return this.connection.onRequest(vscode_languageserver_protocol_1.InlayHintRequest.type, (params, cancel) => {
	                        return handler(params, cancel, this.attachWorkDoneProgress(params));
	                    });
	                },
	                resolve: (handler) => {
	                    return this.connection.onRequest(vscode_languageserver_protocol_1.InlayHintResolveRequest.type, (params, cancel) => {
	                        return handler(params, cancel);
	                    });
	                }
	            };
	        }
	    };
	};
	inlayHint.InlayHintFeature = InlayHintFeature;
	return inlayHint;
}

var diagnostic = {};

var hasRequiredDiagnostic;
function requireDiagnostic () {
	if (hasRequiredDiagnostic) return diagnostic;
	hasRequiredDiagnostic = 1;
	Object.defineProperty(diagnostic, "__esModule", { value: true });
	diagnostic.DiagnosticFeature = void 0;
	const vscode_languageserver_protocol_1 = index.requireMain();
	const DiagnosticFeature = (Base) => {
	    return class extends Base {
	        get diagnostics() {
	            return {
	                refresh: () => {
	                    return this.connection.sendRequest(vscode_languageserver_protocol_1.DiagnosticRefreshRequest.type);
	                },
	                on: (handler) => {
	                    return this.connection.onRequest(vscode_languageserver_protocol_1.DocumentDiagnosticRequest.type, (params, cancel) => {
	                        return handler(params, cancel, this.attachWorkDoneProgress(params), this.attachPartialResultProgress(vscode_languageserver_protocol_1.DocumentDiagnosticRequest.partialResult, params));
	                    });
	                },
	                onWorkspace: (handler) => {
	                    return this.connection.onRequest(vscode_languageserver_protocol_1.WorkspaceDiagnosticRequest.type, (params, cancel) => {
	                        return handler(params, cancel, this.attachWorkDoneProgress(params), this.attachPartialResultProgress(vscode_languageserver_protocol_1.WorkspaceDiagnosticRequest.partialResult, params));
	                    });
	                }
	            };
	        }
	    };
	};
	diagnostic.DiagnosticFeature = DiagnosticFeature;
	return diagnostic;
}

var notebook = {};

var textDocuments = {};

var hasRequiredTextDocuments;
function requireTextDocuments () {
	if (hasRequiredTextDocuments) return textDocuments;
	hasRequiredTextDocuments = 1;
	Object.defineProperty(textDocuments, "__esModule", { value: true });
	textDocuments.TextDocuments = void 0;
	const vscode_languageserver_protocol_1 = index.requireMain();
	class TextDocuments {
	    constructor(configuration) {
	        this._configuration = configuration;
	        this._syncedDocuments = new Map();
	        this._onDidChangeContent = new vscode_languageserver_protocol_1.Emitter();
	        this._onDidOpen = new vscode_languageserver_protocol_1.Emitter();
	        this._onDidClose = new vscode_languageserver_protocol_1.Emitter();
	        this._onDidSave = new vscode_languageserver_protocol_1.Emitter();
	        this._onWillSave = new vscode_languageserver_protocol_1.Emitter();
	    }
	    get onDidOpen() {
	        return this._onDidOpen.event;
	    }
	    get onDidChangeContent() {
	        return this._onDidChangeContent.event;
	    }
	    get onWillSave() {
	        return this._onWillSave.event;
	    }
	    onWillSaveWaitUntil(handler) {
	        this._willSaveWaitUntil = handler;
	    }
	    get onDidSave() {
	        return this._onDidSave.event;
	    }
	    get onDidClose() {
	        return this._onDidClose.event;
	    }
	    get(uri) {
	        return this._syncedDocuments.get(uri);
	    }
	    all() {
	        return Array.from(this._syncedDocuments.values());
	    }
	    keys() {
	        return Array.from(this._syncedDocuments.keys());
	    }
	    listen(connection) {
	        connection.__textDocumentSync = vscode_languageserver_protocol_1.TextDocumentSyncKind.Incremental;
	        const disposables = [];
	        disposables.push(connection.onDidOpenTextDocument((event) => {
	            const td = event.textDocument;
	            const document = this._configuration.create(td.uri, td.languageId, td.version, td.text);
	            this._syncedDocuments.set(td.uri, document);
	            const toFire = Object.freeze({ document });
	            this._onDidOpen.fire(toFire);
	            this._onDidChangeContent.fire(toFire);
	        }));
	        disposables.push(connection.onDidChangeTextDocument((event) => {
	            const td = event.textDocument;
	            const changes = event.contentChanges;
	            if (changes.length === 0) {
	                return;
	            }
	            const { version } = td;
	            if (version === null || version === undefined) {
	                throw new Error(`Received document change event for ${td.uri} without valid version identifier`);
	            }
	            let syncedDocument = this._syncedDocuments.get(td.uri);
	            if (syncedDocument !== undefined) {
	                syncedDocument = this._configuration.update(syncedDocument, changes, version);
	                this._syncedDocuments.set(td.uri, syncedDocument);
	                this._onDidChangeContent.fire(Object.freeze({ document: syncedDocument }));
	            }
	        }));
	        disposables.push(connection.onDidCloseTextDocument((event) => {
	            let syncedDocument = this._syncedDocuments.get(event.textDocument.uri);
	            if (syncedDocument !== undefined) {
	                this._syncedDocuments.delete(event.textDocument.uri);
	                this._onDidClose.fire(Object.freeze({ document: syncedDocument }));
	            }
	        }));
	        disposables.push(connection.onWillSaveTextDocument((event) => {
	            let syncedDocument = this._syncedDocuments.get(event.textDocument.uri);
	            if (syncedDocument !== undefined) {
	                this._onWillSave.fire(Object.freeze({ document: syncedDocument, reason: event.reason }));
	            }
	        }));
	        disposables.push(connection.onWillSaveTextDocumentWaitUntil((event, token) => {
	            let syncedDocument = this._syncedDocuments.get(event.textDocument.uri);
	            if (syncedDocument !== undefined && this._willSaveWaitUntil) {
	                return this._willSaveWaitUntil(Object.freeze({ document: syncedDocument, reason: event.reason }), token);
	            }
	            else {
	                return [];
	            }
	        }));
	        disposables.push(connection.onDidSaveTextDocument((event) => {
	            let syncedDocument = this._syncedDocuments.get(event.textDocument.uri);
	            if (syncedDocument !== undefined) {
	                this._onDidSave.fire(Object.freeze({ document: syncedDocument }));
	            }
	        }));
	        return vscode_languageserver_protocol_1.Disposable.create(() => { disposables.forEach(disposable => disposable.dispose()); });
	    }
	}
	textDocuments.TextDocuments = TextDocuments;
	return textDocuments;
}

var hasRequiredNotebook;
function requireNotebook () {
	if (hasRequiredNotebook) return notebook;
	hasRequiredNotebook = 1;
	Object.defineProperty(notebook, "__esModule", { value: true });
	notebook.NotebookDocuments = notebook.NotebookSyncFeature = void 0;
	const vscode_languageserver_protocol_1 = index.requireMain();
	const textDocuments_1 = requireTextDocuments();
	const NotebookSyncFeature = (Base) => {
	    return class extends Base {
	        get synchronization() {
	            return {
	                onDidOpenNotebookDocument: (handler) => {
	                    return this.connection.onNotification(vscode_languageserver_protocol_1.DidOpenNotebookDocumentNotification.type, (params) => {
	                        handler(params);
	                    });
	                },
	                onDidChangeNotebookDocument: (handler) => {
	                    return this.connection.onNotification(vscode_languageserver_protocol_1.DidChangeNotebookDocumentNotification.type, (params) => {
	                        handler(params);
	                    });
	                },
	                onDidSaveNotebookDocument: (handler) => {
	                    return this.connection.onNotification(vscode_languageserver_protocol_1.DidSaveNotebookDocumentNotification.type, (params) => {
	                        handler(params);
	                    });
	                },
	                onDidCloseNotebookDocument: (handler) => {
	                    return this.connection.onNotification(vscode_languageserver_protocol_1.DidCloseNotebookDocumentNotification.type, (params) => {
	                        handler(params);
	                    });
	                }
	            };
	        }
	    };
	};
	notebook.NotebookSyncFeature = NotebookSyncFeature;
	class CellTextDocumentConnection {
	    onDidOpenTextDocument(handler) {
	        this.openHandler = handler;
	        return vscode_languageserver_protocol_1.Disposable.create(() => { this.openHandler = undefined; });
	    }
	    openTextDocument(params) {
	        this.openHandler && this.openHandler(params);
	    }
	    onDidChangeTextDocument(handler) {
	        this.changeHandler = handler;
	        return vscode_languageserver_protocol_1.Disposable.create(() => { this.changeHandler = handler; });
	    }
	    changeTextDocument(params) {
	        this.changeHandler && this.changeHandler(params);
	    }
	    onDidCloseTextDocument(handler) {
	        this.closeHandler = handler;
	        return vscode_languageserver_protocol_1.Disposable.create(() => { this.closeHandler = undefined; });
	    }
	    closeTextDocument(params) {
	        this.closeHandler && this.closeHandler(params);
	    }
	    onWillSaveTextDocument() {
	        return CellTextDocumentConnection.NULL_DISPOSE;
	    }
	    onWillSaveTextDocumentWaitUntil() {
	        return CellTextDocumentConnection.NULL_DISPOSE;
	    }
	    onDidSaveTextDocument() {
	        return CellTextDocumentConnection.NULL_DISPOSE;
	    }
	}
	CellTextDocumentConnection.NULL_DISPOSE = Object.freeze({ dispose: () => { } });
	class NotebookDocuments {
	    constructor(configurationOrTextDocuments) {
	        if (configurationOrTextDocuments instanceof textDocuments_1.TextDocuments) {
	            this._cellTextDocuments = configurationOrTextDocuments;
	        }
	        else {
	            this._cellTextDocuments = new textDocuments_1.TextDocuments(configurationOrTextDocuments);
	        }
	        this.notebookDocuments = new Map();
	        this.notebookCellMap = new Map();
	        this._onDidOpen = new vscode_languageserver_protocol_1.Emitter();
	        this._onDidChange = new vscode_languageserver_protocol_1.Emitter();
	        this._onDidSave = new vscode_languageserver_protocol_1.Emitter();
	        this._onDidClose = new vscode_languageserver_protocol_1.Emitter();
	    }
	    get cellTextDocuments() {
	        return this._cellTextDocuments;
	    }
	    getCellTextDocument(cell) {
	        return this._cellTextDocuments.get(cell.document);
	    }
	    getNotebookDocument(uri) {
	        return this.notebookDocuments.get(uri);
	    }
	    getNotebookCell(uri) {
	        const value = this.notebookCellMap.get(uri);
	        return value && value[0];
	    }
	    findNotebookDocumentForCell(cell) {
	        const key = typeof cell === 'string' ? cell : cell.document;
	        const value = this.notebookCellMap.get(key);
	        return value && value[1];
	    }
	    get onDidOpen() {
	        return this._onDidOpen.event;
	    }
	    get onDidSave() {
	        return this._onDidSave.event;
	    }
	    get onDidChange() {
	        return this._onDidChange.event;
	    }
	    get onDidClose() {
	        return this._onDidClose.event;
	    }
	    listen(connection) {
	        const cellTextDocumentConnection = new CellTextDocumentConnection();
	        const disposables = [];
	        disposables.push(this.cellTextDocuments.listen(cellTextDocumentConnection));
	        disposables.push(connection.notebooks.synchronization.onDidOpenNotebookDocument((params) => {
	            this.notebookDocuments.set(params.notebookDocument.uri, params.notebookDocument);
	            for (const cellTextDocument of params.cellTextDocuments) {
	                cellTextDocumentConnection.openTextDocument({ textDocument: cellTextDocument });
	            }
	            this.updateCellMap(params.notebookDocument);
	            this._onDidOpen.fire(params.notebookDocument);
	        }));
	        disposables.push(connection.notebooks.synchronization.onDidChangeNotebookDocument((params) => {
	            const notebookDocument = this.notebookDocuments.get(params.notebookDocument.uri);
	            if (notebookDocument === undefined) {
	                return;
	            }
	            notebookDocument.version = params.notebookDocument.version;
	            const oldMetadata = notebookDocument.metadata;
	            let metadataChanged = false;
	            const change = params.change;
	            if (change.metadata !== undefined) {
	                metadataChanged = true;
	                notebookDocument.metadata = change.metadata;
	            }
	            const opened = [];
	            const closed = [];
	            const data = [];
	            const text = [];
	            if (change.cells !== undefined) {
	                const changedCells = change.cells;
	                if (changedCells.structure !== undefined) {
	                    const array = changedCells.structure.array;
	                    notebookDocument.cells.splice(array.start, array.deleteCount, ...(array.cells !== undefined ? array.cells : []));
	                    if (changedCells.structure.didOpen !== undefined) {
	                        for (const open of changedCells.structure.didOpen) {
	                            cellTextDocumentConnection.openTextDocument({ textDocument: open });
	                            opened.push(open.uri);
	                        }
	                    }
	                    if (changedCells.structure.didClose) {
	                        for (const close of changedCells.structure.didClose) {
	                            cellTextDocumentConnection.closeTextDocument({ textDocument: close });
	                            closed.push(close.uri);
	                        }
	                    }
	                }
	                if (changedCells.data !== undefined) {
	                    const cellUpdates = new Map(changedCells.data.map(cell => [cell.document, cell]));
	                    for (let i = 0; i <= notebookDocument.cells.length; i++) {
	                        const change = cellUpdates.get(notebookDocument.cells[i].document);
	                        if (change !== undefined) {
	                            const old = notebookDocument.cells.splice(i, 1, change);
	                            data.push({ old: old[0], new: change });
	                            cellUpdates.delete(change.document);
	                            if (cellUpdates.size === 0) {
	                                break;
	                            }
	                        }
	                    }
	                }
	                if (changedCells.textContent !== undefined) {
	                    for (const cellTextDocument of changedCells.textContent) {
	                        cellTextDocumentConnection.changeTextDocument({ textDocument: cellTextDocument.document, contentChanges: cellTextDocument.changes });
	                        text.push(cellTextDocument.document.uri);
	                    }
	                }
	            }
	            this.updateCellMap(notebookDocument);
	            const changeEvent = { notebookDocument };
	            if (metadataChanged) {
	                changeEvent.metadata = { old: oldMetadata, new: notebookDocument.metadata };
	            }
	            const added = [];
	            for (const open of opened) {
	                added.push(this.getNotebookCell(open));
	            }
	            const removed = [];
	            for (const close of closed) {
	                removed.push(this.getNotebookCell(close));
	            }
	            const textContent = [];
	            for (const change of text) {
	                textContent.push(this.getNotebookCell(change));
	            }
	            if (added.length > 0 || removed.length > 0 || data.length > 0 || textContent.length > 0) {
	                changeEvent.cells = { added, removed, changed: { data, textContent } };
	            }
	            if (changeEvent.metadata !== undefined || changeEvent.cells !== undefined) {
	                this._onDidChange.fire(changeEvent);
	            }
	        }));
	        disposables.push(connection.notebooks.synchronization.onDidSaveNotebookDocument((params) => {
	            const notebookDocument = this.notebookDocuments.get(params.notebookDocument.uri);
	            if (notebookDocument === undefined) {
	                return;
	            }
	            this._onDidSave.fire(notebookDocument);
	        }));
	        disposables.push(connection.notebooks.synchronization.onDidCloseNotebookDocument((params) => {
	            const notebookDocument = this.notebookDocuments.get(params.notebookDocument.uri);
	            if (notebookDocument === undefined) {
	                return;
	            }
	            this._onDidClose.fire(notebookDocument);
	            for (const cellTextDocument of params.cellTextDocuments) {
	                cellTextDocumentConnection.closeTextDocument({ textDocument: cellTextDocument });
	            }
	            this.notebookDocuments.delete(params.notebookDocument.uri);
	            for (const cell of notebookDocument.cells) {
	                this.notebookCellMap.delete(cell.document);
	            }
	        }));
	        return vscode_languageserver_protocol_1.Disposable.create(() => { disposables.forEach(disposable => disposable.dispose()); });
	    }
	    updateCellMap(notebookDocument) {
	        for (const cell of notebookDocument.cells) {
	            this.notebookCellMap.set(cell.document, [cell, notebookDocument]);
	        }
	    }
	}
	notebook.NotebookDocuments = NotebookDocuments;
	return notebook;
}

var moniker = {};

var hasRequiredMoniker;
function requireMoniker () {
	if (hasRequiredMoniker) return moniker;
	hasRequiredMoniker = 1;
	Object.defineProperty(moniker, "__esModule", { value: true });
	moniker.MonikerFeature = void 0;
	const vscode_languageserver_protocol_1 = index.requireMain();
	const MonikerFeature = (Base) => {
	    return class extends Base {
	        get moniker() {
	            return {
	                on: (handler) => {
	                    const type = vscode_languageserver_protocol_1.MonikerRequest.type;
	                    return this.connection.onRequest(type, (params, cancel) => {
	                        return handler(params, cancel, this.attachWorkDoneProgress(params), this.attachPartialResultProgress(type, params));
	                    });
	                },
	            };
	        }
	    };
	};
	moniker.MonikerFeature = MonikerFeature;
	return moniker;
}

var hasRequiredServer;
function requireServer () {
	if (hasRequiredServer) return server;
	hasRequiredServer = 1;
	(function (exports) {
		Object.defineProperty(exports, "__esModule", { value: true });
		exports.createConnection = exports.combineFeatures = exports.combineNotebooksFeatures = exports.combineLanguagesFeatures = exports.combineWorkspaceFeatures = exports.combineWindowFeatures = exports.combineClientFeatures = exports.combineTracerFeatures = exports.combineTelemetryFeatures = exports.combineConsoleFeatures = exports._NotebooksImpl = exports._LanguagesImpl = exports.BulkUnregistration = exports.BulkRegistration = exports.ErrorMessageTracker = void 0;
		const vscode_languageserver_protocol_1 = index.requireMain();
		const Is = requireIs();
		const UUID = requireUuid();
		const progress_1 = requireProgress();
		const configuration_1 = requireConfiguration();
		const workspaceFolder_1 = requireWorkspaceFolder();
		const callHierarchy_1 = requireCallHierarchy();
		const semanticTokens_1 = requireSemanticTokens();
		const showDocument_1 = requireShowDocument();
		const fileOperations_1 = requireFileOperations();
		const linkedEditingRange_1 = requireLinkedEditingRange();
		const typeHierarchy_1 = requireTypeHierarchy();
		const inlineValue_1 = requireInlineValue();
		const inlayHint_1 = requireInlayHint();
		const diagnostic_1 = requireDiagnostic();
		const notebook_1 = requireNotebook();
		const moniker_1 = requireMoniker();
		function null2Undefined(value) {
		    if (value === null) {
		        return undefined;
		    }
		    return value;
		}
		class ErrorMessageTracker {
		    constructor() {
		        this._messages = Object.create(null);
		    }
		    add(message) {
		        let count = this._messages[message];
		        if (!count) {
		            count = 0;
		        }
		        count++;
		        this._messages[message] = count;
		    }
		    sendErrors(connection) {
		        Object.keys(this._messages).forEach(message => {
		            connection.window.showErrorMessage(message);
		        });
		    }
		}
		exports.ErrorMessageTracker = ErrorMessageTracker;
		class RemoteConsoleImpl {
		    constructor() {
		    }
		    rawAttach(connection) {
		        this._rawConnection = connection;
		    }
		    attach(connection) {
		        this._connection = connection;
		    }
		    get connection() {
		        if (!this._connection) {
		            throw new Error('Remote is not attached to a connection yet.');
		        }
		        return this._connection;
		    }
		    fillServerCapabilities(_capabilities) {
		    }
		    initialize(_capabilities) {
		    }
		    error(message) {
		        this.send(vscode_languageserver_protocol_1.MessageType.Error, message);
		    }
		    warn(message) {
		        this.send(vscode_languageserver_protocol_1.MessageType.Warning, message);
		    }
		    info(message) {
		        this.send(vscode_languageserver_protocol_1.MessageType.Info, message);
		    }
		    log(message) {
		        this.send(vscode_languageserver_protocol_1.MessageType.Log, message);
		    }
		    send(type, message) {
		        if (this._rawConnection) {
		            this._rawConnection.sendNotification(vscode_languageserver_protocol_1.LogMessageNotification.type, { type, message }).catch(() => {
		                (0, vscode_languageserver_protocol_1.RAL)().console.error(`Sending log message failed`);
		            });
		        }
		    }
		}
		class _RemoteWindowImpl {
		    constructor() {
		    }
		    attach(connection) {
		        this._connection = connection;
		    }
		    get connection() {
		        if (!this._connection) {
		            throw new Error('Remote is not attached to a connection yet.');
		        }
		        return this._connection;
		    }
		    initialize(_capabilities) {
		    }
		    fillServerCapabilities(_capabilities) {
		    }
		    showErrorMessage(message, ...actions) {
		        let params = { type: vscode_languageserver_protocol_1.MessageType.Error, message, actions };
		        return this.connection.sendRequest(vscode_languageserver_protocol_1.ShowMessageRequest.type, params).then(null2Undefined);
		    }
		    showWarningMessage(message, ...actions) {
		        let params = { type: vscode_languageserver_protocol_1.MessageType.Warning, message, actions };
		        return this.connection.sendRequest(vscode_languageserver_protocol_1.ShowMessageRequest.type, params).then(null2Undefined);
		    }
		    showInformationMessage(message, ...actions) {
		        let params = { type: vscode_languageserver_protocol_1.MessageType.Info, message, actions };
		        return this.connection.sendRequest(vscode_languageserver_protocol_1.ShowMessageRequest.type, params).then(null2Undefined);
		    }
		}
		const RemoteWindowImpl = (0, showDocument_1.ShowDocumentFeature)((0, progress_1.ProgressFeature)(_RemoteWindowImpl));
		(function (BulkRegistration) {
		    function create() {
		        return new BulkRegistrationImpl();
		    }
		    BulkRegistration.create = create;
		})(exports.BulkRegistration || (exports.BulkRegistration = {}));
		class BulkRegistrationImpl {
		    constructor() {
		        this._registrations = [];
		        this._registered = new Set();
		    }
		    add(type, registerOptions) {
		        const method = Is.string(type) ? type : type.method;
		        if (this._registered.has(method)) {
		            throw new Error(`${method} is already added to this registration`);
		        }
		        const id = UUID.generateUuid();
		        this._registrations.push({
		            id: id,
		            method: method,
		            registerOptions: registerOptions || {}
		        });
		        this._registered.add(method);
		    }
		    asRegistrationParams() {
		        return {
		            registrations: this._registrations
		        };
		    }
		}
		(function (BulkUnregistration) {
		    function create() {
		        return new BulkUnregistrationImpl(undefined, []);
		    }
		    BulkUnregistration.create = create;
		})(exports.BulkUnregistration || (exports.BulkUnregistration = {}));
		class BulkUnregistrationImpl {
		    constructor(_connection, unregistrations) {
		        this._connection = _connection;
		        this._unregistrations = new Map();
		        unregistrations.forEach(unregistration => {
		            this._unregistrations.set(unregistration.method, unregistration);
		        });
		    }
		    get isAttached() {
		        return !!this._connection;
		    }
		    attach(connection) {
		        this._connection = connection;
		    }
		    add(unregistration) {
		        this._unregistrations.set(unregistration.method, unregistration);
		    }
		    dispose() {
		        let unregistrations = [];
		        for (let unregistration of this._unregistrations.values()) {
		            unregistrations.push(unregistration);
		        }
		        let params = {
		            unregisterations: unregistrations
		        };
		        this._connection.sendRequest(vscode_languageserver_protocol_1.UnregistrationRequest.type, params).catch(() => {
		            this._connection.console.info(`Bulk unregistration failed.`);
		        });
		    }
		    disposeSingle(arg) {
		        const method = Is.string(arg) ? arg : arg.method;
		        const unregistration = this._unregistrations.get(method);
		        if (!unregistration) {
		            return false;
		        }
		        let params = {
		            unregisterations: [unregistration]
		        };
		        this._connection.sendRequest(vscode_languageserver_protocol_1.UnregistrationRequest.type, params).then(() => {
		            this._unregistrations.delete(method);
		        }, (_error) => {
		            this._connection.console.info(`Un-registering request handler for ${unregistration.id} failed.`);
		        });
		        return true;
		    }
		}
		class RemoteClientImpl {
		    attach(connection) {
		        this._connection = connection;
		    }
		    get connection() {
		        if (!this._connection) {
		            throw new Error('Remote is not attached to a connection yet.');
		        }
		        return this._connection;
		    }
		    initialize(_capabilities) {
		    }
		    fillServerCapabilities(_capabilities) {
		    }
		    register(typeOrRegistrations, registerOptionsOrType, registerOptions) {
		        if (typeOrRegistrations instanceof BulkRegistrationImpl) {
		            return this.registerMany(typeOrRegistrations);
		        }
		        else if (typeOrRegistrations instanceof BulkUnregistrationImpl) {
		            return this.registerSingle1(typeOrRegistrations, registerOptionsOrType, registerOptions);
		        }
		        else {
		            return this.registerSingle2(typeOrRegistrations, registerOptionsOrType);
		        }
		    }
		    registerSingle1(unregistration, type, registerOptions) {
		        const method = Is.string(type) ? type : type.method;
		        const id = UUID.generateUuid();
		        let params = {
		            registrations: [{ id, method, registerOptions: registerOptions || {} }]
		        };
		        if (!unregistration.isAttached) {
		            unregistration.attach(this.connection);
		        }
		        return this.connection.sendRequest(vscode_languageserver_protocol_1.RegistrationRequest.type, params).then((_result) => {
		            unregistration.add({ id: id, method: method });
		            return unregistration;
		        }, (_error) => {
		            this.connection.console.info(`Registering request handler for ${method} failed.`);
		            return Promise.reject(_error);
		        });
		    }
		    registerSingle2(type, registerOptions) {
		        const method = Is.string(type) ? type : type.method;
		        const id = UUID.generateUuid();
		        let params = {
		            registrations: [{ id, method, registerOptions: registerOptions || {} }]
		        };
		        return this.connection.sendRequest(vscode_languageserver_protocol_1.RegistrationRequest.type, params).then((_result) => {
		            return vscode_languageserver_protocol_1.Disposable.create(() => {
		                this.unregisterSingle(id, method).catch(() => { this.connection.console.info(`Un-registering capability with id ${id} failed.`); });
		            });
		        }, (_error) => {
		            this.connection.console.info(`Registering request handler for ${method} failed.`);
		            return Promise.reject(_error);
		        });
		    }
		    unregisterSingle(id, method) {
		        let params = {
		            unregisterations: [{ id, method }]
		        };
		        return this.connection.sendRequest(vscode_languageserver_protocol_1.UnregistrationRequest.type, params).catch(() => {
		            this.connection.console.info(`Un-registering request handler for ${id} failed.`);
		        });
		    }
		    registerMany(registrations) {
		        let params = registrations.asRegistrationParams();
		        return this.connection.sendRequest(vscode_languageserver_protocol_1.RegistrationRequest.type, params).then(() => {
		            return new BulkUnregistrationImpl(this._connection, params.registrations.map(registration => { return { id: registration.id, method: registration.method }; }));
		        }, (_error) => {
		            this.connection.console.info(`Bulk registration failed.`);
		            return Promise.reject(_error);
		        });
		    }
		}
		class _RemoteWorkspaceImpl {
		    constructor() {
		    }
		    attach(connection) {
		        this._connection = connection;
		    }
		    get connection() {
		        if (!this._connection) {
		            throw new Error('Remote is not attached to a connection yet.');
		        }
		        return this._connection;
		    }
		    initialize(_capabilities) {
		    }
		    fillServerCapabilities(_capabilities) {
		    }
		    applyEdit(paramOrEdit) {
		        function isApplyWorkspaceEditParams(value) {
		            return value && !!value.edit;
		        }
		        let params = isApplyWorkspaceEditParams(paramOrEdit) ? paramOrEdit : { edit: paramOrEdit };
		        return this.connection.sendRequest(vscode_languageserver_protocol_1.ApplyWorkspaceEditRequest.type, params);
		    }
		}
		const RemoteWorkspaceImpl = (0, fileOperations_1.FileOperationsFeature)((0, workspaceFolder_1.WorkspaceFoldersFeature)((0, configuration_1.ConfigurationFeature)(_RemoteWorkspaceImpl)));
		class TracerImpl {
		    constructor() {
		        this._trace = vscode_languageserver_protocol_1.Trace.Off;
		    }
		    attach(connection) {
		        this._connection = connection;
		    }
		    get connection() {
		        if (!this._connection) {
		            throw new Error('Remote is not attached to a connection yet.');
		        }
		        return this._connection;
		    }
		    initialize(_capabilities) {
		    }
		    fillServerCapabilities(_capabilities) {
		    }
		    set trace(value) {
		        this._trace = value;
		    }
		    log(message, verbose) {
		        if (this._trace === vscode_languageserver_protocol_1.Trace.Off) {
		            return;
		        }
		        this.connection.sendNotification(vscode_languageserver_protocol_1.LogTraceNotification.type, {
		            message: message,
		            verbose: this._trace === vscode_languageserver_protocol_1.Trace.Verbose ? verbose : undefined
		        }).catch(() => {
		        });
		    }
		}
		class TelemetryImpl {
		    constructor() {
		    }
		    attach(connection) {
		        this._connection = connection;
		    }
		    get connection() {
		        if (!this._connection) {
		            throw new Error('Remote is not attached to a connection yet.');
		        }
		        return this._connection;
		    }
		    initialize(_capabilities) {
		    }
		    fillServerCapabilities(_capabilities) {
		    }
		    logEvent(data) {
		        this.connection.sendNotification(vscode_languageserver_protocol_1.TelemetryEventNotification.type, data).catch(() => {
		            this.connection.console.log(`Sending TelemetryEventNotification failed`);
		        });
		    }
		}
		class _LanguagesImpl {
		    constructor() {
		    }
		    attach(connection) {
		        this._connection = connection;
		    }
		    get connection() {
		        if (!this._connection) {
		            throw new Error('Remote is not attached to a connection yet.');
		        }
		        return this._connection;
		    }
		    initialize(_capabilities) {
		    }
		    fillServerCapabilities(_capabilities) {
		    }
		    attachWorkDoneProgress(params) {
		        return (0, progress_1.attachWorkDone)(this.connection, params);
		    }
		    attachPartialResultProgress(_type, params) {
		        return (0, progress_1.attachPartialResult)(this.connection, params);
		    }
		}
		exports._LanguagesImpl = _LanguagesImpl;
		const LanguagesImpl = (0, moniker_1.MonikerFeature)((0, diagnostic_1.DiagnosticFeature)((0, inlayHint_1.InlayHintFeature)((0, inlineValue_1.InlineValueFeature)((0, typeHierarchy_1.TypeHierarchyFeature)((0, linkedEditingRange_1.LinkedEditingRangeFeature)((0, semanticTokens_1.SemanticTokensFeature)((0, callHierarchy_1.CallHierarchyFeature)(_LanguagesImpl))))))));
		class _NotebooksImpl {
		    constructor() {
		    }
		    attach(connection) {
		        this._connection = connection;
		    }
		    get connection() {
		        if (!this._connection) {
		            throw new Error('Remote is not attached to a connection yet.');
		        }
		        return this._connection;
		    }
		    initialize(_capabilities) {
		    }
		    fillServerCapabilities(_capabilities) {
		    }
		    attachWorkDoneProgress(params) {
		        return (0, progress_1.attachWorkDone)(this.connection, params);
		    }
		    attachPartialResultProgress(_type, params) {
		        return (0, progress_1.attachPartialResult)(this.connection, params);
		    }
		}
		exports._NotebooksImpl = _NotebooksImpl;
		const NotebooksImpl = (0, notebook_1.NotebookSyncFeature)(_NotebooksImpl);
		function combineConsoleFeatures(one, two) {
		    return function (Base) {
		        return two(one(Base));
		    };
		}
		exports.combineConsoleFeatures = combineConsoleFeatures;
		function combineTelemetryFeatures(one, two) {
		    return function (Base) {
		        return two(one(Base));
		    };
		}
		exports.combineTelemetryFeatures = combineTelemetryFeatures;
		function combineTracerFeatures(one, two) {
		    return function (Base) {
		        return two(one(Base));
		    };
		}
		exports.combineTracerFeatures = combineTracerFeatures;
		function combineClientFeatures(one, two) {
		    return function (Base) {
		        return two(one(Base));
		    };
		}
		exports.combineClientFeatures = combineClientFeatures;
		function combineWindowFeatures(one, two) {
		    return function (Base) {
		        return two(one(Base));
		    };
		}
		exports.combineWindowFeatures = combineWindowFeatures;
		function combineWorkspaceFeatures(one, two) {
		    return function (Base) {
		        return two(one(Base));
		    };
		}
		exports.combineWorkspaceFeatures = combineWorkspaceFeatures;
		function combineLanguagesFeatures(one, two) {
		    return function (Base) {
		        return two(one(Base));
		    };
		}
		exports.combineLanguagesFeatures = combineLanguagesFeatures;
		function combineNotebooksFeatures(one, two) {
		    return function (Base) {
		        return two(one(Base));
		    };
		}
		exports.combineNotebooksFeatures = combineNotebooksFeatures;
		function combineFeatures(one, two) {
		    function combine(one, two, func) {
		        if (one && two) {
		            return func(one, two);
		        }
		        else if (one) {
		            return one;
		        }
		        else {
		            return two;
		        }
		    }
		    let result = {
		        __brand: 'features',
		        console: combine(one.console, two.console, combineConsoleFeatures),
		        tracer: combine(one.tracer, two.tracer, combineTracerFeatures),
		        telemetry: combine(one.telemetry, two.telemetry, combineTelemetryFeatures),
		        client: combine(one.client, two.client, combineClientFeatures),
		        window: combine(one.window, two.window, combineWindowFeatures),
		        workspace: combine(one.workspace, two.workspace, combineWorkspaceFeatures),
		        languages: combine(one.languages, two.languages, combineLanguagesFeatures),
		        notebooks: combine(one.notebooks, two.notebooks, combineNotebooksFeatures)
		    };
		    return result;
		}
		exports.combineFeatures = combineFeatures;
		function createConnection(connectionFactory, watchDog, factories) {
		    const logger = (factories && factories.console ? new (factories.console(RemoteConsoleImpl))() : new RemoteConsoleImpl());
		    const connection = connectionFactory(logger);
		    logger.rawAttach(connection);
		    const tracer = (factories && factories.tracer ? new (factories.tracer(TracerImpl))() : new TracerImpl());
		    const telemetry = (factories && factories.telemetry ? new (factories.telemetry(TelemetryImpl))() : new TelemetryImpl());
		    const client = (factories && factories.client ? new (factories.client(RemoteClientImpl))() : new RemoteClientImpl());
		    const remoteWindow = (factories && factories.window ? new (factories.window(RemoteWindowImpl))() : new RemoteWindowImpl());
		    const workspace = (factories && factories.workspace ? new (factories.workspace(RemoteWorkspaceImpl))() : new RemoteWorkspaceImpl());
		    const languages = (factories && factories.languages ? new (factories.languages(LanguagesImpl))() : new LanguagesImpl());
		    const notebooks = (factories && factories.notebooks ? new (factories.notebooks(NotebooksImpl))() : new NotebooksImpl());
		    const allRemotes = [logger, tracer, telemetry, client, remoteWindow, workspace, languages, notebooks];
		    function asPromise(value) {
		        if (value instanceof Promise) {
		            return value;
		        }
		        else if (Is.thenable(value)) {
		            return new Promise((resolve, reject) => {
		                value.then((resolved) => resolve(resolved), (error) => reject(error));
		            });
		        }
		        else {
		            return Promise.resolve(value);
		        }
		    }
		    let shutdownHandler = undefined;
		    let initializeHandler = undefined;
		    let exitHandler = undefined;
		    let protocolConnection = {
		        listen: () => connection.listen(),
		        sendRequest: (type, ...params) => connection.sendRequest(Is.string(type) ? type : type.method, ...params),
		        onRequest: (type, handler) => connection.onRequest(type, handler),
		        sendNotification: (type, param) => {
		            const method = Is.string(type) ? type : type.method;
		            if (arguments.length === 1) {
		                return connection.sendNotification(method);
		            }
		            else {
		                return connection.sendNotification(method, param);
		            }
		        },
		        onNotification: (type, handler) => connection.onNotification(type, handler),
		        onProgress: connection.onProgress,
		        sendProgress: connection.sendProgress,
		        onInitialize: (handler) => {
		            initializeHandler = handler;
		            return {
		                dispose: () => {
		                    initializeHandler = undefined;
		                }
		            };
		        },
		        onInitialized: (handler) => connection.onNotification(vscode_languageserver_protocol_1.InitializedNotification.type, handler),
		        onShutdown: (handler) => {
		            shutdownHandler = handler;
		            return {
		                dispose: () => {
		                    shutdownHandler = undefined;
		                }
		            };
		        },
		        onExit: (handler) => {
		            exitHandler = handler;
		            return {
		                dispose: () => {
		                    exitHandler = undefined;
		                }
		            };
		        },
		        get console() { return logger; },
		        get telemetry() { return telemetry; },
		        get tracer() { return tracer; },
		        get client() { return client; },
		        get window() { return remoteWindow; },
		        get workspace() { return workspace; },
		        get languages() { return languages; },
		        get notebooks() { return notebooks; },
		        onDidChangeConfiguration: (handler) => connection.onNotification(vscode_languageserver_protocol_1.DidChangeConfigurationNotification.type, handler),
		        onDidChangeWatchedFiles: (handler) => connection.onNotification(vscode_languageserver_protocol_1.DidChangeWatchedFilesNotification.type, handler),
		        __textDocumentSync: undefined,
		        onDidOpenTextDocument: (handler) => connection.onNotification(vscode_languageserver_protocol_1.DidOpenTextDocumentNotification.type, handler),
		        onDidChangeTextDocument: (handler) => connection.onNotification(vscode_languageserver_protocol_1.DidChangeTextDocumentNotification.type, handler),
		        onDidCloseTextDocument: (handler) => connection.onNotification(vscode_languageserver_protocol_1.DidCloseTextDocumentNotification.type, handler),
		        onWillSaveTextDocument: (handler) => connection.onNotification(vscode_languageserver_protocol_1.WillSaveTextDocumentNotification.type, handler),
		        onWillSaveTextDocumentWaitUntil: (handler) => connection.onRequest(vscode_languageserver_protocol_1.WillSaveTextDocumentWaitUntilRequest.type, handler),
		        onDidSaveTextDocument: (handler) => connection.onNotification(vscode_languageserver_protocol_1.DidSaveTextDocumentNotification.type, handler),
		        sendDiagnostics: (params) => connection.sendNotification(vscode_languageserver_protocol_1.PublishDiagnosticsNotification.type, params),
		        onHover: (handler) => connection.onRequest(vscode_languageserver_protocol_1.HoverRequest.type, (params, cancel) => {
		            return handler(params, cancel, (0, progress_1.attachWorkDone)(connection, params), undefined);
		        }),
		        onCompletion: (handler) => connection.onRequest(vscode_languageserver_protocol_1.CompletionRequest.type, (params, cancel) => {
		            return handler(params, cancel, (0, progress_1.attachWorkDone)(connection, params), (0, progress_1.attachPartialResult)(connection, params));
		        }),
		        onCompletionResolve: (handler) => connection.onRequest(vscode_languageserver_protocol_1.CompletionResolveRequest.type, handler),
		        onSignatureHelp: (handler) => connection.onRequest(vscode_languageserver_protocol_1.SignatureHelpRequest.type, (params, cancel) => {
		            return handler(params, cancel, (0, progress_1.attachWorkDone)(connection, params), undefined);
		        }),
		        onDeclaration: (handler) => connection.onRequest(vscode_languageserver_protocol_1.DeclarationRequest.type, (params, cancel) => {
		            return handler(params, cancel, (0, progress_1.attachWorkDone)(connection, params), (0, progress_1.attachPartialResult)(connection, params));
		        }),
		        onDefinition: (handler) => connection.onRequest(vscode_languageserver_protocol_1.DefinitionRequest.type, (params, cancel) => {
		            return handler(params, cancel, (0, progress_1.attachWorkDone)(connection, params), (0, progress_1.attachPartialResult)(connection, params));
		        }),
		        onTypeDefinition: (handler) => connection.onRequest(vscode_languageserver_protocol_1.TypeDefinitionRequest.type, (params, cancel) => {
		            return handler(params, cancel, (0, progress_1.attachWorkDone)(connection, params), (0, progress_1.attachPartialResult)(connection, params));
		        }),
		        onImplementation: (handler) => connection.onRequest(vscode_languageserver_protocol_1.ImplementationRequest.type, (params, cancel) => {
		            return handler(params, cancel, (0, progress_1.attachWorkDone)(connection, params), (0, progress_1.attachPartialResult)(connection, params));
		        }),
		        onReferences: (handler) => connection.onRequest(vscode_languageserver_protocol_1.ReferencesRequest.type, (params, cancel) => {
		            return handler(params, cancel, (0, progress_1.attachWorkDone)(connection, params), (0, progress_1.attachPartialResult)(connection, params));
		        }),
		        onDocumentHighlight: (handler) => connection.onRequest(vscode_languageserver_protocol_1.DocumentHighlightRequest.type, (params, cancel) => {
		            return handler(params, cancel, (0, progress_1.attachWorkDone)(connection, params), (0, progress_1.attachPartialResult)(connection, params));
		        }),
		        onDocumentSymbol: (handler) => connection.onRequest(vscode_languageserver_protocol_1.DocumentSymbolRequest.type, (params, cancel) => {
		            return handler(params, cancel, (0, progress_1.attachWorkDone)(connection, params), (0, progress_1.attachPartialResult)(connection, params));
		        }),
		        onWorkspaceSymbol: (handler) => connection.onRequest(vscode_languageserver_protocol_1.WorkspaceSymbolRequest.type, (params, cancel) => {
		            return handler(params, cancel, (0, progress_1.attachWorkDone)(connection, params), (0, progress_1.attachPartialResult)(connection, params));
		        }),
		        onWorkspaceSymbolResolve: (handler) => connection.onRequest(vscode_languageserver_protocol_1.WorkspaceSymbolResolveRequest.type, handler),
		        onCodeAction: (handler) => connection.onRequest(vscode_languageserver_protocol_1.CodeActionRequest.type, (params, cancel) => {
		            return handler(params, cancel, (0, progress_1.attachWorkDone)(connection, params), (0, progress_1.attachPartialResult)(connection, params));
		        }),
		        onCodeActionResolve: (handler) => connection.onRequest(vscode_languageserver_protocol_1.CodeActionResolveRequest.type, (params, cancel) => {
		            return handler(params, cancel);
		        }),
		        onCodeLens: (handler) => connection.onRequest(vscode_languageserver_protocol_1.CodeLensRequest.type, (params, cancel) => {
		            return handler(params, cancel, (0, progress_1.attachWorkDone)(connection, params), (0, progress_1.attachPartialResult)(connection, params));
		        }),
		        onCodeLensResolve: (handler) => connection.onRequest(vscode_languageserver_protocol_1.CodeLensResolveRequest.type, (params, cancel) => {
		            return handler(params, cancel);
		        }),
		        onDocumentFormatting: (handler) => connection.onRequest(vscode_languageserver_protocol_1.DocumentFormattingRequest.type, (params, cancel) => {
		            return handler(params, cancel, (0, progress_1.attachWorkDone)(connection, params), undefined);
		        }),
		        onDocumentRangeFormatting: (handler) => connection.onRequest(vscode_languageserver_protocol_1.DocumentRangeFormattingRequest.type, (params, cancel) => {
		            return handler(params, cancel, (0, progress_1.attachWorkDone)(connection, params), undefined);
		        }),
		        onDocumentOnTypeFormatting: (handler) => connection.onRequest(vscode_languageserver_protocol_1.DocumentOnTypeFormattingRequest.type, (params, cancel) => {
		            return handler(params, cancel);
		        }),
		        onRenameRequest: (handler) => connection.onRequest(vscode_languageserver_protocol_1.RenameRequest.type, (params, cancel) => {
		            return handler(params, cancel, (0, progress_1.attachWorkDone)(connection, params), undefined);
		        }),
		        onPrepareRename: (handler) => connection.onRequest(vscode_languageserver_protocol_1.PrepareRenameRequest.type, (params, cancel) => {
		            return handler(params, cancel);
		        }),
		        onDocumentLinks: (handler) => connection.onRequest(vscode_languageserver_protocol_1.DocumentLinkRequest.type, (params, cancel) => {
		            return handler(params, cancel, (0, progress_1.attachWorkDone)(connection, params), (0, progress_1.attachPartialResult)(connection, params));
		        }),
		        onDocumentLinkResolve: (handler) => connection.onRequest(vscode_languageserver_protocol_1.DocumentLinkResolveRequest.type, (params, cancel) => {
		            return handler(params, cancel);
		        }),
		        onDocumentColor: (handler) => connection.onRequest(vscode_languageserver_protocol_1.DocumentColorRequest.type, (params, cancel) => {
		            return handler(params, cancel, (0, progress_1.attachWorkDone)(connection, params), (0, progress_1.attachPartialResult)(connection, params));
		        }),
		        onColorPresentation: (handler) => connection.onRequest(vscode_languageserver_protocol_1.ColorPresentationRequest.type, (params, cancel) => {
		            return handler(params, cancel, (0, progress_1.attachWorkDone)(connection, params), (0, progress_1.attachPartialResult)(connection, params));
		        }),
		        onFoldingRanges: (handler) => connection.onRequest(vscode_languageserver_protocol_1.FoldingRangeRequest.type, (params, cancel) => {
		            return handler(params, cancel, (0, progress_1.attachWorkDone)(connection, params), (0, progress_1.attachPartialResult)(connection, params));
		        }),
		        onSelectionRanges: (handler) => connection.onRequest(vscode_languageserver_protocol_1.SelectionRangeRequest.type, (params, cancel) => {
		            return handler(params, cancel, (0, progress_1.attachWorkDone)(connection, params), (0, progress_1.attachPartialResult)(connection, params));
		        }),
		        onExecuteCommand: (handler) => connection.onRequest(vscode_languageserver_protocol_1.ExecuteCommandRequest.type, (params, cancel) => {
		            return handler(params, cancel, (0, progress_1.attachWorkDone)(connection, params), undefined);
		        }),
		        dispose: () => connection.dispose()
		    };
		    for (let remote of allRemotes) {
		        remote.attach(protocolConnection);
		    }
		    connection.onRequest(vscode_languageserver_protocol_1.InitializeRequest.type, (params) => {
		        watchDog.initialize(params);
		        if (Is.string(params.trace)) {
		            tracer.trace = vscode_languageserver_protocol_1.Trace.fromString(params.trace);
		        }
		        for (let remote of allRemotes) {
		            remote.initialize(params.capabilities);
		        }
		        if (initializeHandler) {
		            let result = initializeHandler(params, new vscode_languageserver_protocol_1.CancellationTokenSource().token, (0, progress_1.attachWorkDone)(connection, params), undefined);
		            return asPromise(result).then((value) => {
		                if (value instanceof vscode_languageserver_protocol_1.ResponseError) {
		                    return value;
		                }
		                let result = value;
		                if (!result) {
		                    result = { capabilities: {} };
		                }
		                let capabilities = result.capabilities;
		                if (!capabilities) {
		                    capabilities = {};
		                    result.capabilities = capabilities;
		                }
		                if (capabilities.textDocumentSync === undefined || capabilities.textDocumentSync === null) {
		                    capabilities.textDocumentSync = Is.number(protocolConnection.__textDocumentSync) ? protocolConnection.__textDocumentSync : vscode_languageserver_protocol_1.TextDocumentSyncKind.None;
		                }
		                else if (!Is.number(capabilities.textDocumentSync) && !Is.number(capabilities.textDocumentSync.change)) {
		                    capabilities.textDocumentSync.change = Is.number(protocolConnection.__textDocumentSync) ? protocolConnection.__textDocumentSync : vscode_languageserver_protocol_1.TextDocumentSyncKind.None;
		                }
		                for (let remote of allRemotes) {
		                    remote.fillServerCapabilities(capabilities);
		                }
		                return result;
		            });
		        }
		        else {
		            let result = { capabilities: { textDocumentSync: vscode_languageserver_protocol_1.TextDocumentSyncKind.None } };
		            for (let remote of allRemotes) {
		                remote.fillServerCapabilities(result.capabilities);
		            }
		            return result;
		        }
		    });
		    connection.onRequest(vscode_languageserver_protocol_1.ShutdownRequest.type, () => {
		        watchDog.shutdownReceived = true;
		        if (shutdownHandler) {
		            return shutdownHandler(new vscode_languageserver_protocol_1.CancellationTokenSource().token);
		        }
		        else {
		            return undefined;
		        }
		    });
		    connection.onNotification(vscode_languageserver_protocol_1.ExitNotification.type, () => {
		        try {
		            if (exitHandler) {
		                exitHandler();
		            }
		        }
		        finally {
		            if (watchDog.shutdownReceived) {
		                watchDog.exit(0);
		            }
		            else {
		                watchDog.exit(1);
		            }
		        }
		    });
		    connection.onNotification(vscode_languageserver_protocol_1.SetTraceNotification.type, (params) => {
		        tracer.trace = vscode_languageserver_protocol_1.Trace.fromString(params.value);
		    });
		    return protocolConnection;
		}
		exports.createConnection = createConnection;
	} (server));
	return server;
}

var files = {};

var hasRequiredFiles;
function requireFiles () {
	if (hasRequiredFiles) return files;
	hasRequiredFiles = 1;
	(function (exports) {
		Object.defineProperty(exports, "__esModule", { value: true });
		exports.resolveModulePath = exports.FileSystem = exports.resolveGlobalYarnPath = exports.resolveGlobalNodePath = exports.resolve = exports.uriToFilePath = void 0;
		const url = require$$0;
		const path$1 = path;
		const fs$1 = fs;
		const child_process_1 = require$$3;
		function uriToFilePath(uri) {
		    let parsed = url.parse(uri);
		    if (parsed.protocol !== 'file:' || !parsed.path) {
		        return undefined;
		    }
		    let segments = parsed.path.split('/');
		    for (var i = 0, len = segments.length; i < len; i++) {
		        segments[i] = decodeURIComponent(segments[i]);
		    }
		    if (process.platform === 'win32' && segments.length > 1) {
		        let first = segments[0];
		        let second = segments[1];
		        if (first.length === 0 && second.length > 1 && second[1] === ':') {
		            segments.shift();
		        }
		    }
		    return path$1.normalize(segments.join('/'));
		}
		exports.uriToFilePath = uriToFilePath;
		function isWindows() {
		    return process.platform === 'win32';
		}
		function resolve(moduleName, nodePath, cwd, tracer) {
		    const nodePathKey = 'NODE_PATH';
		    const app = [
		        'var p = process;',
		        'p.on(\'message\',function(m){',
		        'if(m.c===\'e\'){',
		        'p.exit(0);',
		        '}',
		        'else if(m.c===\'rs\'){',
		        'try{',
		        'var r=require.resolve(m.a);',
		        'p.send({c:\'r\',s:true,r:r});',
		        '}',
		        'catch(err){',
		        'p.send({c:\'r\',s:false});',
		        '}',
		        '}',
		        '});'
		    ].join('');
		    return new Promise((resolve, reject) => {
		        let env = process.env;
		        let newEnv = Object.create(null);
		        Object.keys(env).forEach(key => newEnv[key] = env[key]);
		        if (nodePath && fs$1.existsSync(nodePath) ) {
		            if (newEnv[nodePathKey]) {
		                newEnv[nodePathKey] = nodePath + path$1.delimiter + newEnv[nodePathKey];
		            }
		            else {
		                newEnv[nodePathKey] = nodePath;
		            }
		            if (tracer) {
		                tracer(`NODE_PATH value is: ${newEnv[nodePathKey]}`);
		            }
		        }
		        newEnv['ELECTRON_RUN_AS_NODE'] = '1';
		        try {
		            let cp = (0, child_process_1.fork)('', [], {
		                cwd: cwd,
		                env: newEnv,
		                execArgv: ['-e', app]
		            });
		            if (cp.pid === void 0) {
		                reject(new Error(`Starting process to resolve node module  ${moduleName} failed`));
		                return;
		            }
		            cp.on('error', (error) => {
		                reject(error);
		            });
		            cp.on('message', (message) => {
		                if (message.c === 'r') {
		                    cp.send({ c: 'e' });
		                    if (message.s) {
		                        resolve(message.r);
		                    }
		                    else {
		                        reject(new Error(`Failed to resolve module: ${moduleName}`));
		                    }
		                }
		            });
		            let message = {
		                c: 'rs',
		                a: moduleName
		            };
		            cp.send(message);
		        }
		        catch (error) {
		            reject(error);
		        }
		    });
		}
		exports.resolve = resolve;
		function resolveGlobalNodePath(tracer) {
		    let npmCommand = 'npm';
		    const env = Object.create(null);
		    Object.keys(process.env).forEach(key => env[key] = process.env[key]);
		    env['NO_UPDATE_NOTIFIER'] = 'true';
		    const options = {
		        encoding: 'utf8',
		        env
		    };
		    if (isWindows()) {
		        npmCommand = 'npm.cmd';
		        options.shell = true;
		    }
		    let handler = () => { };
		    try {
		        process.on('SIGPIPE', handler);
		        let stdout = (0, child_process_1.spawnSync)(npmCommand, ['config', 'get', 'prefix'], options).stdout;
		        if (!stdout) {
		            if (tracer) {
		                tracer(`'npm config get prefix' didn't return a value.`);
		            }
		            return undefined;
		        }
		        let prefix = stdout.trim();
		        if (tracer) {
		            tracer(`'npm config get prefix' value is: ${prefix}`);
		        }
		        if (prefix.length > 0) {
		            if (isWindows()) {
		                return path$1.join(prefix, 'node_modules');
		            }
		            else {
		                return path$1.join(prefix, 'lib', 'node_modules');
		            }
		        }
		        return undefined;
		    }
		    catch (err) {
		        return undefined;
		    }
		    finally {
		        process.removeListener('SIGPIPE', handler);
		    }
		}
		exports.resolveGlobalNodePath = resolveGlobalNodePath;
		function resolveGlobalYarnPath(tracer) {
		    let yarnCommand = 'yarn';
		    let options = {
		        encoding: 'utf8'
		    };
		    if (isWindows()) {
		        yarnCommand = 'yarn.cmd';
		        options.shell = true;
		    }
		    let handler = () => { };
		    try {
		        process.on('SIGPIPE', handler);
		        let results = (0, child_process_1.spawnSync)(yarnCommand, ['global', 'dir', '--json'], options);
		        let stdout = results.stdout;
		        if (!stdout) {
		            if (tracer) {
		                tracer(`'yarn global dir' didn't return a value.`);
		                if (results.stderr) {
		                    tracer(results.stderr);
		                }
		            }
		            return undefined;
		        }
		        let lines = stdout.trim().split(/\r?\n/);
		        for (let line of lines) {
		            try {
		                let yarn = JSON.parse(line);
		                if (yarn.type === 'log') {
		                    return path$1.join(yarn.data, 'node_modules');
		                }
		            }
		            catch (e) {
		            }
		        }
		        return undefined;
		    }
		    catch (err) {
		        return undefined;
		    }
		    finally {
		        process.removeListener('SIGPIPE', handler);
		    }
		}
		exports.resolveGlobalYarnPath = resolveGlobalYarnPath;
		var FileSystem;
		(function (FileSystem) {
		    let _isCaseSensitive = undefined;
		    function isCaseSensitive() {
		        if (_isCaseSensitive !== void 0) {
		            return _isCaseSensitive;
		        }
		        if (process.platform === 'win32') {
		            _isCaseSensitive = false;
		        }
		        else {
		            _isCaseSensitive = !fs$1.existsSync(__filename.toUpperCase()) || !fs$1.existsSync(__filename.toLowerCase());
		        }
		        return _isCaseSensitive;
		    }
		    FileSystem.isCaseSensitive = isCaseSensitive;
		    function isParent(parent, child) {
		        if (isCaseSensitive()) {
		            return path$1.normalize(child).indexOf(path$1.normalize(parent)) === 0;
		        }
		        else {
		            return path$1.normalize(child).toLowerCase().indexOf(path$1.normalize(parent).toLowerCase()) === 0;
		        }
		    }
		    FileSystem.isParent = isParent;
		})(FileSystem = exports.FileSystem || (exports.FileSystem = {}));
		function resolveModulePath(workspaceRoot, moduleName, nodePath, tracer) {
		    if (nodePath) {
		        if (!path$1.isAbsolute(nodePath)) {
		            nodePath = path$1.join(workspaceRoot, nodePath);
		        }
		        return resolve(moduleName, nodePath, nodePath, tracer).then((value) => {
		            if (FileSystem.isParent(nodePath, value)) {
		                return value;
		            }
		            else {
		                return Promise.reject(new Error(`Failed to load ${moduleName} from node path location.`));
		            }
		        }).then(undefined, (_error) => {
		            return resolve(moduleName, resolveGlobalNodePath(tracer), workspaceRoot, tracer);
		        });
		    }
		    else {
		        return resolve(moduleName, resolveGlobalNodePath(tracer), workspaceRoot, tracer);
		    }
		}
		exports.resolveModulePath = resolveModulePath;
	} (files));
	return files;
}

var node;
var hasRequiredNode;
function requireNode () {
	if (hasRequiredNode) return node;
	hasRequiredNode = 1;
	node = index.requireMain();
	return node;
}

var api = {};

var hasRequiredApi;
function requireApi () {
	if (hasRequiredApi) return api;
	hasRequiredApi = 1;
	(function (exports) {
		var __createBinding = (api && api.__createBinding) || (Object.create ? (function(o, m, k, k2) {
		    if (k2 === undefined) k2 = k;
		    var desc = Object.getOwnPropertyDescriptor(m, k);
		    if (!desc || ("get" in desc ? !m.__esModule : desc.writable || desc.configurable)) {
		      desc = { enumerable: true, get: function() { return m[k]; } };
		    }
		    Object.defineProperty(o, k2, desc);
		}) : (function(o, m, k, k2) {
		    if (k2 === undefined) k2 = k;
		    o[k2] = m[k];
		}));
		var __exportStar = (api && api.__exportStar) || function(m, exports) {
		    for (var p in m) if (p !== "default" && !Object.prototype.hasOwnProperty.call(exports, p)) __createBinding(exports, m, p);
		};
		Object.defineProperty(exports, "__esModule", { value: true });
		exports.ProposedFeatures = exports.NotebookDocuments = exports.TextDocuments = exports.SemanticTokensBuilder = void 0;
		const semanticTokens_1 = requireSemanticTokens();
		Object.defineProperty(exports, "SemanticTokensBuilder", { enumerable: true, get: function () { return semanticTokens_1.SemanticTokensBuilder; } });
		__exportStar(index.requireMain(), exports);
		const textDocuments_1 = requireTextDocuments();
		Object.defineProperty(exports, "TextDocuments", { enumerable: true, get: function () { return textDocuments_1.TextDocuments; } });
		const notebook_1 = requireNotebook();
		Object.defineProperty(exports, "NotebookDocuments", { enumerable: true, get: function () { return notebook_1.NotebookDocuments; } });
		__exportStar(requireServer(), exports);
		(function (ProposedFeatures) {
		    ProposedFeatures.all = {
		        __brand: 'features',
		    };
		})(exports.ProposedFeatures || (exports.ProposedFeatures = {}));
	} (api));
	return api;
}

var hasRequiredMain;
function requireMain () {
	if (hasRequiredMain) return main;
	hasRequiredMain = 1;
	(function (exports) {
		/// <reference path="../../typings/thenable.d.ts" />
		var __createBinding = (main && main.__createBinding) || (Object.create ? (function(o, m, k, k2) {
		    if (k2 === undefined) k2 = k;
		    var desc = Object.getOwnPropertyDescriptor(m, k);
		    if (!desc || ("get" in desc ? !m.__esModule : desc.writable || desc.configurable)) {
		      desc = { enumerable: true, get: function() { return m[k]; } };
		    }
		    Object.defineProperty(o, k2, desc);
		}) : (function(o, m, k, k2) {
		    if (k2 === undefined) k2 = k;
		    o[k2] = m[k];
		}));
		var __exportStar = (main && main.__exportStar) || function(m, exports) {
		    for (var p in m) if (p !== "default" && !Object.prototype.hasOwnProperty.call(exports, p)) __createBinding(exports, m, p);
		};
		Object.defineProperty(exports, "__esModule", { value: true });
		exports.createConnection = exports.Files = void 0;
		const Is = requireIs();
		const server_1 = requireServer();
		const fm = requireFiles();
		const node_1 = requireNode();
		__exportStar(requireNode(), exports);
		__exportStar(requireApi(), exports);
		(function (Files) {
		    Files.uriToFilePath = fm.uriToFilePath;
		    Files.resolveGlobalNodePath = fm.resolveGlobalNodePath;
		    Files.resolveGlobalYarnPath = fm.resolveGlobalYarnPath;
		    Files.resolve = fm.resolve;
		    Files.resolveModulePath = fm.resolveModulePath;
		})(exports.Files || (exports.Files = {}));
		function endProtocolConnection() {
		    {
		        return;
		    }
		}
		let _shutdownReceived = false;
		let exitTimer = undefined;
		function setupExitTimer() {
		    const argName = '--clientProcessId';
		    function runTimer(value) {
		        try {
		            let processId = parseInt(value);
		            if (!isNaN(processId)) {
		                exitTimer = setInterval(() => {
		                    try {
		                        process.kill(processId, 0);
		                    }
		                    catch (ex) {
		                        endProtocolConnection();
		                        process.exit(_shutdownReceived ? 0 : 1);
		                    }
		                }, 3000);
		            }
		        }
		        catch (e) {
		        }
		    }
		    for (let i = 2; i < process.argv.length; i++) {
		        let arg = process.argv[i];
		        if (arg === argName && i + 1 < process.argv.length) {
		            runTimer(process.argv[i + 1]);
		            return;
		        }
		        else {
		            let args = arg.split('=');
		            if (args[0] === argName) {
		                runTimer(args[1]);
		            }
		        }
		    }
		}
		setupExitTimer();
		const watchDog = {
		    initialize: (params) => {
		        const processId = params.processId;
		        if (Is.number(processId) && exitTimer === undefined) {
		            setInterval(() => {
		                try {
		                    process.kill(processId, 0);
		                }
		                catch (ex) {
		                    process.exit(_shutdownReceived ? 0 : 1);
		                }
		            }, 3000);
		        }
		    },
		    get shutdownReceived() {
		        return _shutdownReceived;
		    },
		    set shutdownReceived(value) {
		        _shutdownReceived = value;
		    },
		    exit: (code) => {
		        process.exit(code);
		    }
		};
		function createConnection(arg1, arg2, arg3, arg4) {
		    let factories;
		    let input;
		    let output;
		    let options;
		    if (arg1 !== void 0 && arg1.__brand === 'features') {
		        factories = arg1;
		        arg1 = arg2;
		        arg2 = arg3;
		        arg3 = arg4;
		    }
		    if (node_1.ConnectionStrategy.is(arg1) || node_1.ConnectionOptions.is(arg1)) {
		        options = arg1;
		    }
		    else {
		        input = arg1;
		        output = arg2;
		        options = arg3;
		    }
		    return _createConnection(input, output, options, factories);
		}
		exports.createConnection = createConnection;
		function _createConnection(input, output, options, factories) {
		    if (!input && !output && process.argv.length > 2) {
		        let port = void 0;
		        let pipeName = void 0;
		        let argv = process.argv.slice(2);
		        for (let i = 0; i < argv.length; i++) {
		            let arg = argv[i];
		            if (arg === '--node-ipc') {
		                input = new node_1.IPCMessageReader(process);
		                output = new node_1.IPCMessageWriter(process);
		                break;
		            }
		            else if (arg === '--stdio') {
		                input = process.stdin;
		                output = process.stdout;
		                break;
		            }
		            else if (arg === '--socket') {
		                port = parseInt(argv[i + 1]);
		                break;
		            }
		            else if (arg === '--pipe') {
		                pipeName = argv[i + 1];
		                break;
		            }
		            else {
		                var args = arg.split('=');
		                if (args[0] === '--socket') {
		                    port = parseInt(args[1]);
		                    break;
		                }
		                else if (args[0] === '--pipe') {
		                    pipeName = args[1];
		                    break;
		                }
		            }
		        }
		        if (port) {
		            let transport = (0, node_1.createServerSocketTransport)(port);
		            input = transport[0];
		            output = transport[1];
		        }
		        else if (pipeName) {
		            let transport = (0, node_1.createServerPipeTransport)(pipeName);
		            input = transport[0];
		            output = transport[1];
		        }
		    }
		    var commandLineMessage = 'Use arguments of createConnection or set command line parameters: \'--node-ipc\', \'--stdio\' or \'--socket={number}\'';
		    if (!input) {
		        throw new Error('Connection input stream is not set. ' + commandLineMessage);
		    }
		    if (!output) {
		        throw new Error('Connection output stream is not set. ' + commandLineMessage);
		    }
		    if (Is.func(input.read) && Is.func(input.on)) {
		        let inputStream = input;
		        inputStream.on('end', () => {
		            process.exit(_shutdownReceived ? 0 : 1);
		        });
		        inputStream.on('close', () => {
		            process.exit(_shutdownReceived ? 0 : 1);
		        });
		    }
		    const connectionFactory = (logger) => {
		        const result = (0, node_1.createProtocolConnection)(input, output, logger, options);
		        return result;
		    };
		    return (0, server_1.createConnection)(connectionFactory, watchDog, factories);
		}
	} (main));
	return main;
}

var mainExports = requireMain();

// Both CSI (colors, inverse-video gutters, clear-line) and OSC (terminal hyperlinks).
const ansi = /\u001b\][^\u0007\u001b]*(?:\u0007|\u001b\\)|(?:\u001b\[|\u009b)[0-?]*[ -/]*[@-~]/g;
const virtualCodeNote = /^\s*(?:TS18074:\s*)?This location is in virtual code produced by the content mapper\b.*$/;
const diagnosticMessage = /^(error|warning|suggestion|message)\s+([\w.-]*?[A-Za-z_][\w.-]*?)(-?\d+):\s?(.*)$/;
const SEVERITY = {
    warning: mainExports.DiagnosticSeverity.Warning,
    suggestion: mainExports.DiagnosticSeverity.Hint,
    message: mainExports.DiagnosticSeverity.Information
};
/**
 * Parse native tsc/tsgo output, preferably `--pretty true` (underlines supply end positions).
 * Plain output has only starts, so its fallback range is one UTF-16 character. No compiler API
 * is loaded. Source excerpts and related-location excerpts are never part of the message chain.
 */
function parseTypeScriptDiagnostics(output, cwd) {
    const result = [];
    let current;
    let body = [];
    const flush = () => {
        if (current) {
            result.push(parseBody(current, body));
        }
        current = undefined;
        body = [];
    };
    for (const line of output.replace(ansi, '').split(/\r\n|[\r\n]/)) {
        const next = parseHeader(line, cwd);
        if (next) {
            flush();
            current = next;
        }
        else if (current) {
            // Watch/build summaries, --listFiles, tracing and --extendedDiagnostics aren't messages.
            // Continuations are indented, except URLs embedded in content-mapper parse errors.
            if (line && !/^(?:\s|https?:\/\/|\d+\s|\.\.\.\s*$)/.test(line)) {
                flush();
            }
            else {
                body.push(line);
            }
        }
    }
    flush();
    return result;
}
function parseHeader(line, cwd) {
    // A related location is indented. Don't mistake an error-looking related message for a header.
    if (/^\s/.test(line)) {
        return;
    }
    let location;
    let file;
    let start;
    let end;
    let message = line;
    // Greedy paths intentionally allow spaces, parentheses and Windows drive letters.
    if ((location = /^(.*)\((\d+),(\d+)(?:,(\d+),(\d+))?\):\s*(.*)$/.exec(line))) {
        file = location[1];
        start = position(location[2], location[3]);
        end = location[4] ? position(location[4], location[5]) : undefined;
        message = location[6];
    }
    else if ((location = /^(.*):(\d+):(\d+)\s+-\s+(.*)$/.exec(line))) {
        file = location[1];
        start = position(location[2], location[3]);
        message = location[4];
    }
    else if ((location = /^(.*):\s*((?:error|warning|suggestion|message)\s+.*)$/.exec(line))) {
        file = location[1];
        message = location[2];
    }
    const match = diagnosticMessage.exec(message);
    if (!match) {
        return;
    }
    const range = start
        ? { start, end: end ?? { ...start, character: start.character + 1 } }
        : { start: { line: 0, character: 0 }, end: { line: 0, character: 0 } };
    return {
        filePath: file ? resolvePath(file, cwd) : null,
        diagnostic: {
            range,
            severity: SEVERITY[match[1]] ?? mainExports.DiagnosticSeverity.Error,
            source: match[2] === 'TS' ? undefined : match[2],
            code: Number(match[3]),
            message: match[4],
            ...(!start ? { data: { positionUnknown: true } } : {})
        }
    };
}
function parseBody(result, body) {
    const messages = [result.diagnostic.message];
    const excerpts = [];
    let related = false;
    let inExcerpt = false;
    for (let i = 0; i < body.length; i++) {
        const line = body[i];
        if (virtualCodeNote.test(line)) {
            // A related declaration can be virtual even when the primary error is mapped (e.g.
            // a missing component prop). Only primary message-chain notes classify its range.
            if (!related) {
                result.inVirtualCode = true;
            }
            continue;
        }
        if (/^\s+.+:\d+:\d+\s+-\s+/.test(line)) {
            related = true;
            continue;
        }
        // TS's gutter is the (possibly padded) line number followed by one space.
        // Some tsc-compatible tools additionally include a pipe in that gutter.
        const source = /^(\s*\d+(?:\s+\|)?[ \t])(.*)$/.exec(line);
        const marker = body[i + 1];
        if (source && marker && /^[\s|]*[~^][\s~^]*$/.test(marker)) {
            inExcerpt = true;
            if (!related) {
                excerpts.push(source[2]);
                const marks = marker.slice(source[1].length);
                const last = Math.max(marks.lastIndexOf('~'), marks.lastIndexOf('^'));
                const end = {
                    line: Number(source[1].trim().split(/\s/)[0]) - 1,
                    character: last + 1
                };
                const range = result.diagnostic.range;
                if (last >= 0 &&
                    (end.line > range.start.line ||
                        (end.line === range.start.line && end.character > range.start.character))) {
                    range.end = end;
                }
            }
            i++;
            continue;
        }
        // Plain output can contain empty lines inside a multiline message. Trim only its edges.
        if (!related && !inExcerpt) {
            messages.push(line);
        }
    }
    if (virtualCodeNote.test(messages[0])) {
        result.inVirtualCode = true;
        messages[0] = '';
    }
    result.diagnostic.message = messages.join('\n').trimEnd();
    if (excerpts.length) {
        result.generatedText = excerpts.join('\n');
    }
    return result;
}
function position(line, character) {
    return { line: Math.max(0, Number(line) - 1), character: Math.max(0, Number(character) - 1) };
}
function resolvePath(file, cwd) {
    // Also parse captured Windows output when the consumer/tests run on another platform.
    if (path__namespace.win32.isAbsolute(cwd) && !path__namespace.posix.isAbsolute(cwd)) {
        return path__namespace.win32.resolve(cwd, file);
    }
    if (/^[A-Za-z]:[\\/]|^\\\\/.test(file)) {
        return path__namespace.win32.normalize(file);
    }
    return path__namespace.resolve(cwd, file);
}

const SVELTE_TYPES_PATTERN = /[\\/]node_modules[\\/]svelte[\\/]types[\\/]index\.d\.ts$/;
/**
 * TypeScript 7 reads declarations from disk, unlike the TS6 language service whose snapshots
 * mask Svelte's catch-all module. Remove that fallback only from Svelte's own declarations, so
 * missing component imports are errors while a project's custom ambient modules keep working.
 *
 * Resolve each config's Svelte upfront (to avoid a second compiler run on a fresh install) and
 * also match any `node_modules/svelte/types/index.d.ts` reported by `tsc --listFiles` (such as a
 * dependency's private copy). Returned paths are canonical, deduplicated paths actually replaced
 * by this invocation.
 *
 * This intentionally patches installed files. Atomic replacement breaks pnpm/store hardlinks
 * instead of truncating their shared inode, and leaves symlinks pointing at the patched file.
 * No TypeScript compiler API is loaded.
 */
async function removeSvelteAmbientDeclarations(tsconfigPaths, programFiles = []) {
    const candidates = new Set();
    for (const config of tsconfigPaths) {
        try {
            const pkg = require.resolve('svelte/package.json', {
                paths: [path__namespace.dirname(path__namespace.resolve(config))]
            });
            candidates.add(path__namespace.join(path__namespace.dirname(pkg), 'types', 'index.d.ts'));
        }
        catch (error) {
            if (errorCode(error) !== 'MODULE_NOT_FOUND') {
                throw failure(`resolve Svelte from ${config}`, error);
            }
        }
    }
    for (const filename of programFiles) {
        if (SVELTE_TYPES_PATTERN.test(filename)) {
            candidates.add(filename);
        }
    }
    const patched = [];
    const seen = new Set();
    for (const candidate of candidates) {
        let filename;
        try {
            filename = await fs.promises.realpath(candidate);
        }
        catch (error) {
            if (isMissing(error))
                continue;
            throw failure(`resolve declaration ${candidate}`, error);
        }
        if (seen.has(filename))
            continue;
        seen.add(filename);
        try {
            const original = await fs.promises.readFile(filename, 'utf8');
            const updated = blankAmbientDeclarations(original);
            if (updated !== original && (await replaceAtomically(filename, original, updated))) {
                patched.push(filename);
            }
        }
        catch (error) {
            throw failure(`remove Svelte's ambient '*.svelte' declaration from ${candidate}`, error);
        }
    }
    return patched;
}
function blankAmbientDeclarations(text) {
    return text.replace(/declare module (['"])\*\.svelte\1 \{[\s\S]*?\n\}/g, (match) => match.replace(/[^\r\n]/g, ' '));
}
async function replaceAtomically(filename, original, updated) {
    const temporary = path__namespace.join(path__namespace.dirname(filename), `.svelte-check-${require$$4.randomUUID()}.tmp`);
    let created = false;
    try {
        const { mode } = await fs.promises.stat(filename);
        const handle = await fs.promises.open(temporary, 'wx', mode);
        created = true;
        try {
            await handle.writeFile(updated, 'utf8');
            await handle.chmod(mode);
            await handle.sync();
        }
        finally {
            await handle.close();
        }
        const current = await fs.promises.readFile(filename, 'utf8');
        if (current !== original) {
            if (current === updated)
                return false; // Another checker already did the same work.
            throw new Error('The file changed while preparing its replacement; retry the check');
        }
        await fs.promises.rename(temporary, filename);
        return true;
    }
    finally {
        if (created) {
            await fs.promises.unlink(temporary).catch((error) => {
                if (!isMissing(error))
                    throw error;
            });
        }
    }
}
function errorCode(error) {
    return error?.code;
}
function isMissing(error) {
    return errorCode(error) === 'ENOENT' || errorCode(error) === 'ENOTDIR';
}
function failure(action, error) {
    return new Error(`Could not ${action}: ${error instanceof Error ? error.message : String(error)}`);
}

const BIN_NAMES = {
    tsrs: 'tsrs',
    '@typescript/native-preview': 'tsgo'
};
const BASE_COMPILER_ARGS = [
    '--runExternalCode',
    '--noEmit',
    '--pretty',
    'true',
    '--noErrorTruncation',
    '--locale',
    'en'
];
function resolveCompiler(pkg) {
    const packageDirectory = path__namespace.dirname(pkg.packageJsonPath);
    const packageJson = JSON.parse(fs__namespace.readFileSync(pkg.packageJsonPath, 'utf8'));
    const binName = BIN_NAMES[packageJson.name] ?? 'tsc';
    const binEntry = typeof packageJson.bin === 'string' ? packageJson.bin : packageJson.bin?.[binName];
    if (typeof binEntry !== 'string') {
        throw new index.svelteCheckTs7Exports.SvelteCheckTs7Error(`TypeScript ${pkg.version} (${pkg.packageJsonPath}) has no ${binName} CLI.`);
    }
    const bin = path__namespace.resolve(packageDirectory, binEntry);
    let header;
    try {
        const fd = fs__namespace.openSync(bin, 'r');
        try {
            const bytes = Buffer.alloc(256);
            const length = fs__namespace.readSync(fd, bytes, 0, bytes.length, 0);
            header = bytes.toString('utf8', 0, length);
        }
        finally {
            fs__namespace.closeSync(fd);
        }
    }
    catch (error) {
        throw new index.svelteCheckTs7Exports.SvelteCheckTs7Error(`Cannot read TypeScript CLI ${bin}: ${String(error)}`);
    }
    const nodeScript = /\.[cm]?js$/i.test(bin) || /^#![^\r\n]*\bnode\b/.test(header);
    return { bin, nodeScript, packageDirectory, pkg };
}
function compilerEnv(compiler) {
    return {
        // The pipeline sets its Svelte config override just before getDiagnostics.
        ...process.env,
        PATH: path__namespace.dirname(process.execPath) + path__namespace.delimiter + (process.env.PATH ?? ''),
        SVELTE_CONTENT_MAPPER_TYPESCRIPT: process.env.SVELTE_CONTENT_MAPPER_TYPESCRIPT ?? compiler.packageDirectory,
        // Unlike editors, svelte-check must report template parse errors, just like its TS6 path.
        SVELTE_TS_CONTENT_MAPPER_EMIT_ON_TEMPLATE_ERROR: 'false'
    };
}
function buildInfoPath(compiler, root, tsconfig, workspacePath) {
    // Stable across processes, but never collide with another config or compiler install.
    // TypeScript only creates this file/directory when incremental checking is enabled.
    return path__namespace.join(diagnosticCache.getCacheDir(workspacePath ?? path__namespace.dirname(root)), 'ts7', require$$4.createHash('sha256')
        .update(JSON.stringify([tsconfig, compiler.pkg.packageJsonPath, compiler.pkg.version]))
        .digest('hex') + '.tsbuildinfo');
}
function checkCompilerArgs(compiler, root, project, options) {
    const args = [
        '--project',
        project.tsconfig,
        ...(options.watch ? ['--watch', '--preserveWatchOutput'] : []),
        ...BASE_COMPILER_ARGS,
        '--listFiles',
        // explainFiles wins over listFiles and replaces its absolute paths with prose.
        // Membership is internal metadata, regardless of the user's presentation options.
        '--explainFiles',
        'false',
        // Even an inherited incremental/composite setting on an invalid config must never
        // write buildinfo into the project. The CLI accepts this path without enabling caching.
        '--tsBuildInfoFile',
        buildInfoPath(compiler, root, project.tsconfig, options.workspacePath)
    ];
    if (options.incremental ||
        project.rawConfig.compilerOptions?.incremental ||
        project.rawConfig.compilerOptions?.composite) {
        args.push('--incremental', 'true');
    }
    return args;
}
function spawnCompiler(compiler, tsconfig, args) {
    const command = compiler.nodeScript ? process.execPath : compiler.bin;
    const child = require$$3.spawn(command, compiler.nodeScript ? [compiler.bin, ...args] : args, {
        cwd: path__namespace.dirname(tsconfig),
        env: compilerEnv(compiler),
        stdio: ['ignore', 'pipe', 'pipe']
    });
    return { child, command };
}
function isCompilerFailure(output, parsed, expectDiagnostics) {
    const plain = stripAnsi(output);
    return ((expectDiagnostics && parsed.length === 0) ||
        /(?:^|\n)(?:panic:|fatal error:|(?:[\w.]*Error):|thread ['"].* panicked|\s*at .+\(.+:\d+:\d+\))/m.test(plain) ||
        (parsed.length === 0 &&
            /(?:^|\n)[^\n]*\b(?:error|warning)\s+(?:TS|svelte-)\S*:/i.test(plain)));
}
function projectReferences(project) {
    if (!Array.isArray(project.rawConfig.references))
        return [];
    const dir = path__namespace.dirname(project.tsconfig);
    return project.rawConfig.references
        .filter((ref) => typeof ref?.path === 'string')
        .map((ref) => toConfigPath(path__namespace.resolve(dir, ref.path)));
}
async function runShowConfig(compiler, project) {
    assertConfigExists(project);
    const shown = await runCompiler(compiler, project.tsconfig, [
        '--project',
        project.tsconfig,
        ...BASE_COMPILER_ARGS,
        '--showConfig'
    ]);
    const configDiagnostics = parseDiagnosticsOrThrow(shown, project);
    let rawConfig;
    if (shown.code === 0) {
        try {
            rawConfig = JSON.parse(shown.stdout);
        }
        catch {
            // Handled below alongside nonzero exits.
        }
    }
    if (!rawConfig) {
        // Config errors are reported by the final checking pass, not replaced by JSON
        // parse errors. Direct references still let us discover the rest of a solution.
        if (configDiagnostics.length === 0) {
            throw new index.svelteCheckTs7Exports.SvelteCheckTs7Error(`TypeScript CLI --showConfig returned no configuration for ${project.tsconfig}:\n${shown.output.trim()}`);
        }
        rawConfig = readConfig(project.tsconfig) ?? {};
    }
    if (!('contentMappers' in rawConfig)) {
        const mappers = inheritedMappers(project.tsconfig);
        if (mappers !== undefined) {
            rawConfig.contentMappers = mappers;
        }
    }
    return rawConfig;
}
async function discoverProjectGraph(compiler, root) {
    const graph = [{ tsconfig: root, rawConfig: {} }];
    const seen = new Set([configKey(root)]);
    for (const project of graph) {
        project.rawConfig = await runShowConfig(compiler, project);
        for (const referenced of projectReferences(project)) {
            const key = configKey(referenced);
            if (!seen.has(key)) {
                seen.add(key);
                graph.push({
                    tsconfig: referenced,
                    rawConfig: {},
                    referencedBy: project.tsconfig
                });
            }
        }
    }
    return graph;
}
function parseDiagnosticsOrThrow(result, project) {
    const parsed = parseTypeScriptDiagnostics(result.output, path__namespace.dirname(project.tsconfig));
    // Normal tsc exit codes are 0 (success), 1 (diagnostics, no emit) and 2 (emit skipped).
    // A crash with a diagnostic printed before it must not be mistaken for a normal check.
    if (result.code > 2 ||
        result.code < 0 ||
        isCompilerFailure(result.output, parsed, result.code !== 0)) {
        throw new index.svelteCheckTs7Exports.SvelteCheckTs7Error(`TypeScript CLI failed for ${project.tsconfig} (exit ${result.code}):\n${result.output.trim()}`);
    }
    return parsed;
}
/**
 * The compiler CLI is the authority for config parsing, file discovery and diagnostics. In
 * particular, --showConfig's roots aren't a program's file list: only --listFiles follows imports
 * (including mapped Svelte imports outside include). Each reference is loaded with its own config.
 *
 * We deliberately don't use --build: it can emit users' JS/declarations, and --build --noEmit
 * cannot supply declarations to dependent projects. Consequently native reference diagnostics
 * such as TS6305/TS6310 are retained; this backend does not emulate the API's source redirects.
 */
function createTypeScript7CliBackend(pkg, tsconfig, options) {
    const root = toConfigPath(path__namespace.resolve(tsconfig));
    const compiler = resolveCompiler(pkg);
    let disposed = false;
    // Also serialize overlapping watch requests so ambient edits and buildinfo don't race.
    let pending = Promise.resolve([]);
    async function collect() {
        if (disposed) {
            throw new index.svelteCheckTs7Exports.SvelteCheckTs7Error('The TypeScript CLI backend has been disposed.');
        }
        const graph = await discoverProjectGraph(compiler, root);
        const configs = graph.map((project) => project.tsconfig);
        // Patch each configured project's own Svelte before the compiler runs. A complete native
        // file list can reveal additional private Svelte installs; only recheck if those changed.
        await patchSvelteAmbientDeclarations(configs);
        for (;;) {
            const results = [];
            for (const project of graph) {
                assertConfigExists(project);
                const checked = await runCompiler(compiler, project.tsconfig, checkCompilerArgs(compiler, root, project, options));
                results.push({
                    tsconfig: project.tsconfig,
                    rawConfig: project.rawConfig,
                    files: programFiles(checked.stdout, path__namespace.dirname(project.tsconfig)),
                    diagnostics: parseDiagnosticsOrThrow(checked, project)
                });
            }
            const patched = await patchSvelteAmbientDeclarations([], // no need to search package.json next to tsconfig.json again
            [...new Set(results.flatMap((project) => project.files))]);
            if (patched.length === 0) {
                return results;
            }
        }
    }
    return {
        getDiagnostics() {
            const next = pending.then(collect, collect);
            pending = next;
            return next;
        },
        async dispose() {
            disposed = true;
            await pending.catch(() => { });
        }
    };
}
async function patchSvelteAmbientDeclarations(configs, files) {
    try {
        return await removeSvelteAmbientDeclarations(configs, files);
    }
    catch (error) {
        if (error instanceof index.svelteCheckTs7Exports.SvelteCheckTs7Error)
            throw error;
        throw new index.svelteCheckTs7Exports.SvelteCheckTs7Error(`Cannot prepare Svelte declarations for TypeScript: ${error instanceof Error ? error.message : String(error)}`);
    }
}
function runCompiler(compiler, tsconfig, args) {
    return new Promise((resolve, reject) => {
        const { child, command } = spawnCompiler(compiler, tsconfig, args);
        let stdout = '';
        let stderr = '';
        child.stdout.setEncoding('utf8').on('data', (chunk) => (stdout += chunk));
        child.stderr.setEncoding('utf8').on('data', (chunk) => (stderr += chunk));
        child.on('error', (error) => {
            reject(new index.svelteCheckTs7Exports.SvelteCheckTs7Error(`Cannot start TypeScript CLI ${command}: ${error.message}`));
        });
        child.on('close', (code, signal) => {
            // Don't interleave user/mapper stderr logs into a pretty diagnostic's source excerpt.
            const output = stdout + (stderr ? '\n' + stderr : '');
            if (signal || code === null) {
                reject(new index.svelteCheckTs7Exports.SvelteCheckTs7Error(`TypeScript CLI terminated (${signal ?? 'unknown exit status'}):\n${output}`));
            }
            else {
                resolve({ output, stdout, code });
            }
        });
    });
}
function stripAnsi(text) {
    return text.replace(/\u001b\[[0-9;]*m/g, '');
}
function programFiles(output, cwd) {
    // Native --listFiles prints one absolute path per line, even with --pretty. Don't confuse
    // source excerpts, error messages or summary lines with file names (paths may contain spaces).
    return [
        ...new Set(stripAnsi(output)
            .split(/\r?\n/)
            .filter((line) => path__namespace.isAbsolute(line) &&
            !/\s(?:error|warning|suggestion|message)\s+[\w.-]+:/i.test(line))
            .map((file) => path__namespace.resolve(cwd, file)))
    ];
}
function toConfigPath(file) {
    return path__namespace.extname(file).toLowerCase() === '.json' ? file : path__namespace.join(file, 'tsconfig.json');
}
function isConfigFile(tsconfig) {
    try {
        return fs__namespace.statSync(tsconfig).isFile();
    }
    catch {
        return false;
    }
}
function missingConfigError(project) {
    return new index.svelteCheckTs7Exports.SvelteCheckTs7Error(`TypeScript could not load ${project.tsconfig}` +
        (project.referencedBy
            ? `, which ${project.referencedBy} references. Its files would not be checked.`
            : ''));
}
function assertConfigExists(project) {
    if (isConfigFile(project.tsconfig))
        return;
    // A deleted or inaccessible config must never turn into a partially checked solution.
    throw missingConfigError(project);
}
function configKey(file) {
    try {
        file = fs__namespace.realpathSync(file);
    }
    catch {
        // Missing configs still participate in discovery so their diagnostics aren't lost.
    }
    return process.platform === 'win32' ? file.toLowerCase() : file;
}
function extendedFiles(config, tsconfig) {
    const bases = Array.isArray(config.extends) ? config.extends : [config.extends];
    const dir = path__namespace.dirname(tsconfig);
    return bases
        .filter((base) => typeof base === 'string')
        .map((base) => resolveExtends(base, dir))
        .filter((resolved) => !!resolved);
}
function collectExtendedConfigs(file, seen = new Set()) {
    const key = configKey(file);
    if (seen.has(key))
        return [];
    seen.add(key);
    const config = readConfig(file);
    if (!config)
        return [];
    return extendedFiles(config, file).flatMap((resolved) => [
        resolved,
        ...collectExtendedConfigs(resolved, seen)
    ]);
}
/** Only a fallback for metadata omitted by --showConfig; never a compiler config parser. */
function readConfig(file) {
    try {
        const text = fs__namespace.readFileSync(file, 'utf8').replace(/^\uFEFF/, '');
        // Preserve string literals, replacing only comments and commas outside strings.
        const uncommented = text.replace(/"(?:\\.|[^"\\])*"|\/\/[^\r\n]*|\/\*[\s\S]*?\*\//g, (match) => (match.startsWith('"') ? match : ' '));
        const config = JSON.parse(uncommented.replace(/"(?:\\.|[^"\\])*"|,\s*(?=[}\]])/g, (match) => match.startsWith('"') ? match : ''));
        return config && typeof config === 'object' && !Array.isArray(config) ? config : undefined;
    }
    catch {
        return undefined; // The compiler owns missing-file/JSON/extends diagnostics.
    }
}
function inheritedMappers(file, seen = new Set()) {
    const key = configKey(file);
    if (seen.has(key))
        return undefined;
    const config = readConfig(file);
    if (!config)
        return undefined;
    if ('contentMappers' in config)
        return config.contentMappers;
    const nextSeen = new Set(seen).add(key);
    let result;
    for (const resolved of extendedFiles(config, file)) {
        const mappers = inheritedMappers(resolved, nextSeen);
        if (mappers !== undefined)
            result = mappers;
    }
    return result;
}
function resolveExtends(base, directory) {
    if (base.startsWith('.') || path__namespace.isAbsolute(base)) {
        const resolved = path__namespace.resolve(directory, base);
        return [resolved, resolved + '.json'].find(isConfigFile);
    }
    try {
        const packageJson = require.resolve(base + '/package.json', { paths: [directory] });
        const config = JSON.parse(fs__namespace.readFileSync(packageJson, 'utf8')).tsconfig;
        if (typeof config === 'string') {
            return path__namespace.resolve(path__namespace.dirname(packageJson), config);
        }
    }
    catch {
        // Config subpaths and export-restricted packages need not expose package.json.
    }
    for (const name of [base, base + '.json', base + '/tsconfig.json']) {
        try {
            const resolved = require.resolve(name, { paths: [directory] });
            if (resolved.endsWith('.json')) {
                return resolved;
            }
        }
        catch {
            // Native --showConfig reports unresolved extends.
        }
    }
    return undefined;
}

/**
 * The project's TypeScript 7, resolved from the tsconfig directory: `typescript`,
 * `@typescript/native`, or tsrs (a Rust port of TypeScript 7 with the same API), in this order.
 *
 * Requires 7.1, the first version with content mappers. 7.0 ignores the tsconfig's
 * `contentMappers` and the API's `runExternalCode` without any error, so Svelte files would
 * silently not be checked.
 */
function resolveTypeScript7(tsconfigPath) {
    const moduleNames = ['typescript', index.TS7_ALIAS, '@typescript/native-preview', index.TSRS];
    const found = [];
    for (const directory of new Set([path__namespace.dirname(tsconfigPath), __dirname])) {
        for (const moduleName of moduleNames) {
            const pkg = index.findPackage(moduleName, directory);
            if (pkg) {
                found.push({
                    moduleName,
                    version: pkg.version,
                    packageJsonPath: pkg.packageJsonPath
                });
            }
        }
    }
    const supported = found.find((pkg) => index.isSupportedTypeScript7(index.parseVersion(pkg.version)));
    if (supported) {
        return supported;
    }
    const typescript7 = found.find((pkg) => index.parseVersion(pkg.version).major >= 7);
    const requirement = "svelte-check's content-mapper backend requires TypeScript 7.1 or higher";
    throw new index.svelteCheckTs7Exports.SvelteCheckTs7Error((typescript7
        ? `${requirement}, found ${typescript7.version} (${typescript7.packageJsonPath}). ` +
            'TypeScript 7.0 has no content mappers, so it would silently skip Svelte files.'
        : `${requirement} in the project, as \`typescript\`, as \`${index.TS7_ALIAS}\` or as \`${index.TSRS}\` (found ${found.map((pkg) => `${pkg.moduleName} ${pkg.version}`).join(', ') || 'none'}).`) +
        '\n' +
        index.INSTALL_TYPESCRIPT_7);
}

/**
 * Native `tsc --watch` cycle markers (with `--locale en --preserveWatchOutput`).
 * Note: deleting a tsconfig emits `error TS5083` + `Watching for file changes.` without a
 * preceding `File change detected...` header, so cycles are framed by the trailing marker.
 */
const WATCH_START_REGEX = /\b(?:Starting compilation in watch mode|File change detected\. Starting incremental compilation)\.\.\./;
const WATCH_DONE_REGEX = /(?:\bFound (\d+) errors?\.\s*)?Watching for file changes\.\s*$/;
const SVELTE_FILE_REGEX = /\.svelte$/i;
const NODE_MODULES_REGEX = /[\\/]node_modules[\\/]/;
/** Short window to coalesce multi-project watch cycles triggered by a shared file edit. */
const COALESCE_MS = 150;
/**
 * Persistent `tsc --watch` backend for TypeScript 7.1+.
 *
 * Delegates file watching to native `tsc --watch` (one process per project in the reference graph)
 * rather than chokidar, avoiding per-directory/per-file descriptor exhaustion while keeping both
 * TypeScript's in-memory program and `@sveltejs/ts-content-mapper` warm across edits.
 */
function createTypeScript7WatchBackend(pkg, tsconfig, options) {
    const root = toConfigPath(path__namespace.resolve(tsconfig));
    const compiler = resolveCompiler(pkg);
    let disposed = false;
    let started = false;
    let graph = [];
    const byKey = new Map();
    const seenDeclarations = new Set();
    const pendingChangedSvelteFiles = new Set();
    let syncDepth = 0;
    let coalesceTimer;
    let lastStateKey;
    let lastSvelteHashes = new Map();
    let onUpdateCallback;
    let startup;
    let cycleChain = Promise.resolve();
    function createProjectEntry(project, missing = false) {
        const extendedConfigs = missing ? [] : collectExtendedConfigs(project.tsconfig);
        return {
            tsconfig: project.tsconfig,
            rawConfig: project.rawConfig,
            referencedBy: project.referencedBy,
            extendedConfigs,
            configFingerprint: missing ? '' : fingerprintConfigs(project.tsconfig, extendedConfigs),
            files: [],
            diagnostics: [],
            compiling: !missing,
            missing,
            stopping: false
        };
    }
    function markMissing(project) {
        project.missing = true;
        project.files = [];
        project.diagnostics = [];
        project.fatalError = undefined;
    }
    function failStartup(error) {
        const pending = startup;
        startup = undefined;
        pending?.reject(error);
    }
    function spawnProjectWatcher(project) {
        const entry = createProjectEntry(project);
        const args = checkCompilerArgs(compiler, root, project, { ...options, watch: true });
        const { child, command } = spawnCompiler(compiler, project.tsconfig, args);
        entry.child = child;
        let stdoutBuf = '';
        let cycleStdout = '';
        let cycleStderr = '';
        const finish = (fatalMessage) => {
            if (fatalMessage !== undefined) {
                entry.fatalError = new index.svelteCheckTs7Exports.SvelteCheckTs7Error(fatalMessage);
            }
            entry.compiling = false;
            queueCycleComplete(entry);
        };
        const handleLine = (rawLine) => {
            if (entry.stopping || disposed)
                return;
            const plain = stripAnsi(rawLine);
            if (WATCH_START_REGEX.test(plain)) {
                entry.compiling = true;
                cycleStdout = '';
                cycleStderr = '';
                clearTimeout(coalesceTimer);
                return;
            }
            const doneMatch = WATCH_DONE_REGEX.exec(plain);
            if (!doneMatch) {
                cycleStdout += rawLine + '\n';
                return;
            }
            const stdout = cycleStdout;
            const output = stdout + (cycleStderr ? '\n' + cycleStderr : '');
            cycleStdout = '';
            cycleStderr = '';
            const reportedErrors = doneMatch[1] !== undefined ? Number(doneMatch[1]) : 0;
            if (!isConfigFile(entry.tsconfig)) {
                markMissing(entry);
            }
            else {
                entry.missing = false;
                const parsed = parseTypeScriptDiagnostics(output, path__namespace.dirname(entry.tsconfig));
                if (isCompilerFailure(output, parsed, reportedErrors > 0)) {
                    entry.fatalError = new index.svelteCheckTs7Exports.SvelteCheckTs7Error(`TypeScript CLI watch failed for ${entry.tsconfig}:\n${output.trim()}`);
                    entry.files = [];
                    entry.diagnostics = [];
                }
                else {
                    entry.fatalError = undefined;
                    entry.diagnostics = parsed;
                    entry.files = programFiles(stdout, path__namespace.dirname(entry.tsconfig));
                }
            }
            finish();
        };
        child.stdout.setEncoding('utf8').on('data', (chunk) => {
            if (entry.stopping || disposed)
                return;
            stdoutBuf += chunk;
            const lines = stdoutBuf.split(/\r?\n/);
            stdoutBuf = lines.pop() ?? '';
            for (const line of lines)
                handleLine(line);
        });
        child.stderr.setEncoding('utf8').on('data', (chunk) => {
            if (!entry.stopping && !disposed)
                cycleStderr += chunk;
        });
        child.on('error', (error) => {
            if (!entry.stopping && !disposed) {
                finish(`Cannot start TypeScript CLI ${command}: ${error.message}`);
            }
        });
        child.on('close', (code, signal) => {
            if (entry.stopping || disposed)
                return;
            const output = (cycleStdout +
                stdoutBuf +
                (cycleStderr ? '\n' + cycleStderr : '')).trim();
            finish(`TypeScript CLI watch terminated for ${entry.tsconfig} (${signal ?? `exit ${code ?? 'unknown'}`}):\n${output}`);
        });
        return entry;
    }
    function queueCycleComplete(project) {
        cycleChain = cycleChain
            .then(() => handleCycleComplete(project))
            .catch((error) => {
            if (startup) {
                failStartup(error);
            }
            else {
                project.fatalError =
                    error instanceof index.svelteCheckTs7Exports.SvelteCheckTs7Error
                        ? error
                        : new index.svelteCheckTs7Exports.SvelteCheckTs7Error(error instanceof Error ? error.message : String(error));
                scheduleSettle(0);
            }
        });
    }
    async function handleCycleComplete(project) {
        if (disposed || project.stopping || !graph.includes(project)) {
            return;
        }
        syncDepth++;
        try {
            if (!project.missing && !project.fatalError) {
                // Reload config metadata & project references if this tsconfig (or a base it
                // extends) changed on disk.
                const nextExtended = collectExtendedConfigs(project.tsconfig);
                const nextFingerprint = fingerprintConfigs(project.tsconfig, nextExtended);
                if (nextFingerprint !== project.configFingerprint) {
                    try {
                        project.rawConfig = await runShowConfig(compiler, project);
                    }
                    catch (error) {
                        if (!isConfigFile(project.tsconfig)) {
                            markMissing(project);
                            return;
                        }
                        throw error;
                    }
                    project.extendedConfigs = nextExtended;
                    project.configFingerprint = nextFingerprint;
                    await syncReferences();
                }
                // Patch any newly discovered private Svelte installs (e.g. a dependency's copy).
                const newDeclarations = project.files.filter((file) => SVELTE_TYPES_PATTERN.test(file) && !seenDeclarations.has(file));
                for (const file of newDeclarations)
                    seenDeclarations.add(file);
                if (newDeclarations.length > 0) {
                    const patched = await patchSvelteAmbientDeclarations([], newDeclarations);
                    if (patched.length > 0) {
                        // tsc --watch may not watch inside node_modules; restart active watchers
                        // so they pick up the patched declaration immediately.
                        await restartActiveWatchers();
                        return;
                    }
                }
            }
        }
        finally {
            syncDepth--;
        }
        if (startup) {
            if (syncDepth === 0 && allIdle()) {
                const pending = startup;
                startup = undefined;
                const firstFatal = graph.find((p) => p.fatalError)?.fatalError;
                if (firstFatal) {
                    await dispose();
                    pending.reject(firstFatal);
                }
                else {
                    pending.resolve();
                }
            }
            return;
        }
        scheduleSettle(COALESCE_MS);
    }
    async function restartActiveWatchers() {
        const nextGraph = [];
        for (const existing of graph) {
            const key = configKey(existing.tsconfig);
            if (existing.missing) {
                nextGraph.push(existing);
                continue;
            }
            await disposeProject(existing);
            const replacement = spawnProjectWatcher(existing);
            byKey.set(key, replacement);
            nextGraph.push(replacement);
        }
        if (!disposed) {
            graph = nextGraph;
        }
    }
    async function syncReferences() {
        const rootEntry = graph[0];
        if (!rootEntry)
            return;
        const nextGraph = [];
        const nextKeys = new Set();
        const queue = [
            { tsconfig: rootEntry.tsconfig }
        ];
        const queuedKeys = new Set([configKey(rootEntry.tsconfig)]);
        for (const { tsconfig: currentTsconfig, referencedBy } of queue) {
            const key = configKey(currentTsconfig);
            let entry = byKey.get(key);
            if (!entry || (entry.missing && !entry.child && isConfigFile(currentTsconfig))) {
                if (isConfigFile(currentTsconfig)) {
                    const project = {
                        tsconfig: currentTsconfig,
                        rawConfig: {},
                        referencedBy
                    };
                    project.rawConfig = await runShowConfig(compiler, project);
                    await patchSvelteAmbientDeclarations([currentTsconfig]);
                    entry = spawnProjectWatcher(project);
                }
                else {
                    entry = createProjectEntry({ tsconfig: currentTsconfig, rawConfig: {}, referencedBy }, true);
                }
                // Register in byKey immediately so dispose() can clean up provisional children,
                // while keeping graph committed only after the full sync succeeds.
                byKey.set(key, entry);
            }
            else {
                entry.referencedBy = referencedBy;
            }
            nextGraph.push(entry);
            nextKeys.add(key);
            for (const referenced of projectReferences(entry)) {
                const refKey = configKey(referenced);
                if (!queuedKeys.has(refKey)) {
                    queuedKeys.add(refKey);
                    queue.push({ tsconfig: referenced, referencedBy: entry.tsconfig });
                }
            }
        }
        // Stop watchers for projects that are no longer referenced.
        for (const [key, entry] of [...byKey]) {
            if (!nextKeys.has(key)) {
                byKey.delete(key);
                await disposeProject(entry);
            }
        }
        if (!disposed) {
            graph = nextGraph;
        }
    }
    function allIdle() {
        return graph.length > 0 && graph.every((project) => !project.compiling);
    }
    function scheduleSettle(delayMs) {
        clearTimeout(coalesceTimer);
        if (disposed || syncDepth > 0 || !allIdle())
            return;
        coalesceTimer = setTimeout(() => {
            if (!disposed && syncDepth === 0 && allIdle() && recordSnapshotIfChanged()) {
                void onUpdateCallback?.();
            }
        }, delayMs);
    }
    function currentError() {
        for (const project of graph) {
            if (project.fatalError)
                return project.fatalError;
            if (project.missing)
                return missingConfigError(project);
        }
        return undefined;
    }
    /**
     * Compares the settled watch state against the last emitted run. Returns `false` for no-op
     * cycles (e.g. cache writes in `.svelte-check` or edits in excluded directories) where neither
     * diagnostics, program membership, `.svelte` content, nor any source/config stat changed.
     */
    function recordSnapshotIfChanged() {
        const error = currentError();
        const svelteHashes = new Map();
        const fileStats = new Map();
        let svelteChanged = false;
        if (!error) {
            for (const project of graph) {
                recordStat(fileStats, project.tsconfig);
                for (const base of project.extendedConfigs)
                    recordStat(fileStats, base);
                for (const file of project.files) {
                    if (NODE_MODULES_REGEX.test(file))
                        continue;
                    recordStat(fileStats, file);
                    if (SVELTE_FILE_REGEX.test(file) && !svelteHashes.has(file)) {
                        svelteHashes.set(file, hashFile(file));
                    }
                }
            }
            for (const [file, previous] of lastSvelteHashes) {
                if (svelteHashes.get(file) !== previous) {
                    pendingChangedSvelteFiles.add(file);
                    svelteChanged = true;
                }
            }
        }
        const stateKey = error
            ? JSON.stringify({ error: error.message })
            : JSON.stringify([
                graph.map((p) => [p.tsconfig, p.files, p.diagnostics]),
                [...fileStats].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
            ]);
        if (stateKey === lastStateKey && !svelteChanged) {
            return false;
        }
        if (!error) {
            lastSvelteHashes = svelteHashes;
        }
        lastStateKey = stateKey;
        return true;
    }
    // Best-effort synchronous cleanup so abrupt process exit never orphans tsc --watch children.
    const killOnExit = () => {
        for (const project of byKey.values()) {
            if (isChildRunning(project.child)) {
                try {
                    project.child.kill('SIGTERM');
                }
                catch {
                    // already exited
                }
            }
        }
    };
    process.once('exit', killOnExit);
    async function dispose() {
        process.removeListener('exit', killOnExit);
        if (disposed)
            return;
        disposed = true;
        clearTimeout(coalesceTimer);
        failStartup(new index.svelteCheckTs7Exports.SvelteCheckTs7Error('The TypeScript CLI watch backend has been disposed.'));
        await Promise.all([...byKey.values()].map(disposeProject));
        byKey.clear();
        graph = [];
    }
    return {
        async start(onUpdate) {
            if (started) {
                throw new Error('TypeScript 7 watch backend has already been started.');
            }
            started = true;
            onUpdateCallback = onUpdate;
            try {
                // Fail fast on missing root or referenced tsconfig on startup, matching tsc.
                const discovered = await discoverProjectGraph(compiler, root);
                await patchSvelteAmbientDeclarations(discovered.map((p) => p.tsconfig));
                const initialReady = new Promise((resolve, reject) => {
                    startup = { resolve, reject };
                });
                for (const project of discovered) {
                    const entry = spawnProjectWatcher(project);
                    byKey.set(configKey(project.tsconfig), entry);
                    graph.push(entry);
                }
                await initialReady;
                recordSnapshotIfChanged();
                await onUpdate();
            }
            catch (error) {
                await dispose();
                throw error;
            }
        },
        takeChangedSvelteFiles() {
            const files = [...pendingChangedSvelteFiles];
            pendingChangedSvelteFiles.clear();
            return files;
        },
        async getDiagnostics() {
            if (disposed) {
                throw new index.svelteCheckTs7Exports.SvelteCheckTs7Error('The TypeScript CLI watch backend has been disposed.');
            }
            const error = currentError();
            if (error)
                throw error;
            return graph.map((project) => ({
                tsconfig: project.tsconfig,
                rawConfig: project.rawConfig,
                files: [...project.files],
                diagnostics: [...project.diagnostics]
            }));
        },
        dispose
    };
}
/**
 * `--watch` for the native TypeScript 7 path: keeps `tsc --watch` alive per project and only
 * re-compiles `.svelte` files whose content changed between watch cycles. Never resolves.
 */
async function watch(opts, writer, svelteCheck, backend) {
    let running = false;
    let rerun = false;
    const shutdown = (exitCode) => {
        void svelteCheck.dispose().finally(() => process.exit(exitCode));
    };
    process.once('SIGINT', () => shutdown(130));
    process.once('SIGTERM', () => shutdown(143));
    async function check() {
        if (running) {
            rerun = true;
            return;
        }
        running = true;
        try {
            for (const file of backend.takeChangedSvelteFiles()) {
                svelteCheck.fileChanged(file, 'changed');
            }
            index.writeDiagnostics(opts.workspaceUri, writer, await svelteCheck.getDiagnostics());
        }
        catch (error) {
            // also unexpected errors: keep watching, the next change may fix it
            writer.failure(error);
        }
        finally {
            running = false;
            if (rerun) {
                rerun = false;
                void check();
            }
        }
    }
    try {
        await backend.start(check);
    }
    catch (error) {
        if (!(error instanceof index.svelteCheckTs7Exports.SvelteCheckTs7Error)) {
            throw error;
        }
        writer.failure(error);
        await svelteCheck.dispose();
        process.exit(1);
    }
    // Keep watching until terminated by a signal.
    await new Promise(() => { });
}
function isChildRunning(child) {
    return !!child && child.exitCode === null && child.signalCode === null;
}
async function disposeProject(project) {
    if (project.stopping)
        return;
    project.stopping = true;
    const child = project.child;
    if (!isChildRunning(child))
        return;
    await new Promise((resolve) => {
        const timer = setTimeout(resolve, 1000);
        timer.unref?.();
        const done = () => {
            clearTimeout(timer);
            resolve();
        };
        child.once('close', done);
        try {
            child.kill('SIGTERM');
        }
        catch {
            done();
        }
    });
}
function hashFile(file) {
    try {
        return require$$4.createHash('sha256').update(fs__namespace.readFileSync(file)).digest('hex');
    }
    catch {
        return '<missing>';
    }
}
function fingerprintConfigs(tsconfig, extendedConfigs) {
    return require$$4.createHash('sha256')
        .update([tsconfig, ...extendedConfigs].map((f) => `${f}\0${hashFile(f)}`).join('\0'))
        .digest('hex');
}
function recordStat(stats, file) {
    if (stats.has(file))
        return;
    try {
        const info = fs__namespace.statSync(file);
        stats.set(file, `${info.mtimeMs}:${info.size}:${info.ino}`);
    }
    catch {
        stats.set(file, '<missing>');
    }
}

/**
 * svelte-check on TypeScript 7.1+: automatic with a primary TypeScript 7.1 installation, or
 * selected through --tsgo when the native compiler is installed alongside TypeScript 5/6.
 * Diagnostics come from the compiler CLI; the language-server still supports its API backend
 * for programmatic callers. Svelte files use the content mapper configured in the tsconfig.
 */
async function run(opts) {
    const writer = index.instantiateWriter(opts);
    // validated in options.ts
    const tsconfig = opts.tsconfig;
    let svelteCheck;
    let watchBackend;
    try {
        // The TypeScript 7 path targets Svelte 5 for now.
        const svelte = index.findPackage('svelte', path__namespace.dirname(tsconfig));
        if (svelte && parseInt(svelte.version, 10) < 5) {
            throw new index.svelteCheckTs7Exports.SvelteCheckTs7Error(`svelte-check's TypeScript 7.1 content-mapper backend supports Svelte 5 only, found Svelte ${svelte.version}`);
        }
        const typescriptPackage = resolveTypeScript7(tsconfig);
        // which path runs, also when it's implied by TypeScript 7.1 as `typescript` or by tsrs (stderr keeps
        // the machine-readable output as it is)
        console.error(`svelte-check: experimental TypeScript 7 support, with TypeScript ${typescriptPackage.version} (${typescriptPackage.moduleName})`);
        ensureNodeOnPath();
        // Make the content mapper parse Svelte scripts with the exact TypeScript 7 checking them.
        // A value the user set is kept.
        process.env.SVELTE_CONTENT_MAPPER_TYPESCRIPT ??= path__namespace.dirname(typescriptPackage.packageJsonPath);
        // The CLI backend captures its subprocess environment when it spawns tsc.
        if (opts.config) {
            process.env.SVELTE_TS_CONTENT_MAPPER_CONFIG = opts.config;
        }
        else {
            delete process.env.SVELTE_TS_CONTENT_MAPPER_CONFIG;
        }
        // Scope cleanup to this entry config's graph: another --tsconfig can share the workspace.
        const cacheDir = opts.incremental
            ? path__namespace.join(diagnosticCache.getCacheDir(opts.workspaceUri.fsPath), 'content-mapper', require$$4.createHash('sha256').update(tsconfig).digest('hex'))
            : undefined;
        if (cacheDir) {
            process.env.SVELTE_TS_CONTENT_MAPPER_CACHE = cacheDir;
        }
        else {
            delete process.env.SVELTE_TS_CONTENT_MAPPER_CACHE;
        }
        const backendOptions = {
            incremental: opts.incremental,
            workspacePath: opts.workspaceUri.fsPath
        };
        watchBackend = opts.watch
            ? createTypeScript7WatchBackend(typescriptPackage, tsconfig, backendOptions)
            : undefined;
        const cli = watchBackend ??
            createTypeScript7CliBackend(typescriptPackage, tsconfig, backendOptions);
        svelteCheck = new index.svelteCheckTs7Exports.SvelteCheckTs7(opts.workspaceUri.fsPath, {
            tsconfig,
            cli: cacheDir ? withMapperCacheCleanup(cli, cacheDir) : cli,
            configPath: opts.config,
            compilerWarnings: opts.compilerWarnings,
            diagnosticSources: opts.diagnosticSources,
            diagnosticCache: opts.incremental
                ? diagnosticCache.createDiagnosticsCache(opts.workspaceUri.fsPath)
                : undefined
        });
    }
    catch (error) {
        if (!(error instanceof index.svelteCheckTs7Exports.SvelteCheckTs7Error)) {
            throw error;
        }
        writer.failure(error);
        process.exit(1);
    }
    if (watchBackend) {
        await watch(opts, writer, svelteCheck, watchBackend);
        return;
    }
    let result = null;
    try {
        result = index.writeDiagnostics(opts.workspaceUri, writer, await svelteCheck.getDiagnostics());
    }
    catch (error) {
        if (!(error instanceof index.svelteCheckTs7Exports.SvelteCheckTs7Error)) {
            throw error;
        }
        writer.failure(error);
    }
    finally {
        await svelteCheck.dispose();
    }
    if (!result) {
        process.exit(1);
    }
    index.exitAfterFlush(index.getExitCode(result, opts));
}
/** Only the checker sees the complete program, including deletions with no new transforms. */
function withMapperCacheCleanup(cli, dir) {
    return {
        async getDiagnostics() {
            const projects = await cli.getDiagnostics();
            try {
                const stale = new Set(fs__namespace.readdirSync(dir).filter((name) => /^[a-f0-9]{64}\.json$/.test(name)));
                for (const { tsconfig, files } of projects) {
                    for (const file of files) {
                        if (!/\.svelte$/i.test(file))
                            continue;
                        // Same key as @sveltejs/ts-content-mapper's cacheEntry.
                        const key = require$$4.createHash('sha256')
                            .update(JSON.stringify([path__namespace.normalize(tsconfig), path__namespace.normalize(file)]))
                            .digest('hex');
                        stale.delete(`${key}.json`);
                    }
                }
                for (const name of stale)
                    fs__namespace.rmSync(path__namespace.join(dir, name), { force: true });
            }
            catch {
                // The optional cache may be absent or read-only.
            }
            return projects;
        },
        dispose: cli.dispose?.bind(cli)
    };
}
/**
 * TypeScript starts the content mapper with the command in its package.json, `node …`. Make that
 * the Node.js that runs svelte-check, which also works when `node` isn't on PATH (version
 * managers like nvm, GUI apps).
 */
function ensureNodeOnPath() {
    if (!path__namespace.basename(process.execPath).toLowerCase().startsWith('node')) {
        return;
    }
    const nodeDirectory = path__namespace.dirname(process.execPath);
    const currentPath = process.env.PATH ?? '';
    if (currentPath.split(path__namespace.delimiter)[0] !== nodeDirectory) {
        process.env.PATH = nodeDirectory + path__namespace.delimiter + currentPath;
    }
}

exports.run = run;
