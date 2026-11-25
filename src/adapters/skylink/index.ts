import { BridgeAdapter, PartialContractEventParams } from "../../helpers/bridgeAdapter.type";
import { getTxDataFromEVMEventLogs } from "../../helpers/processTransactions";

/*
SkyLink is Sky Protocol's (ex-MakerDAO) native bridge for USDS and sUSDS between
Ethereum and Base / Optimism / Unichain (github.com/sky-ecosystem/op-token-bridge),
Arbitrum (github.com/sky-ecosystem/arbitrum-token-bridge), and Solana / Avalanche
(LayerZero V2 OFT lock adapters on the Ethereum side, github.com/sky-ecosystem/sky-oapp-oft).

OP-stack and Arbitrum corridors are tracked on both sides. The Solana corridor is
tracked from the Ethereum-side OFT adapters only (non-EVM destination).
*/

const L1_USDS = "0xdC035D45d973E3EC169d2276DDab16f1e407384F";
const L1_SUSDS = "0xa3931d71877C0E7a3148CB7Eb4463524FEc27fbD";

// OP-stack corridors: Sky L1TokenBridge / L2TokenBridge per chain
const opStackBridges = {
  base: {
    l1Bridge: "0xA5874756416Fa632257eEA380CAbd2E87cED352A",
    l2Bridge: "0xee44cdb68D618d58F75d9fe0818B640BD7B8A7B7",
  },
  optimism: {
    l1Bridge: "0x3d25B7d486caE1810374d37A48BCf0963c9B8057",
    l2Bridge: "0x8F41DBF6b8498561Ce1d73AF16CD9C0d8eE20ba6",
  },
  unichain: {
    l1Bridge: "0xDF0535a4C96c9Cd8921d8FeC92A7680b281681d2",
    l2Bridge: "0xa13152006D0216Fe4627a0D3B006087A6a55D752",
  },
} as { [chain: string]: { l1Bridge: string; l2Bridge: string } };

// Arbitrum corridor: Sky L1TokenGateway / L2TokenGateway
const ARBITRUM_L1_GATEWAY = "0x84b9700E28B23F873b82c1BEb23d86C091b6079E";
const ARBITRUM_L2_GATEWAY = "0x13F7F24CA959359a4D710D32c715D4bce273C793";
const ARBITRUM_USDS = "0x6491c05A82219b8D1479057361ff1654749b876b";
const ARBITRUM_SUSDS = "0xdDb46999F8891663a8F2828d25298f70416d7610";

// LayerZero V2 OFT adapters on Ethereum (lock/unlock; Solana + Avalanche corridors)
const ETH_USDS_OFT = "0x1e1D42781FC170EF9da004Fb735f56F0276d01B8";
const ETH_SUSDS_OFT = "0x85A3FE4DA2a6cB98A5bdF62458B0dB8471B9f0f1";
// LayerZero V2 OFT adapters on Avalanche (mint/burn) and the tokens they move
const AVAX_USDS_OFT = "0x4fec40719fD9a8AE3F8E20531669DEC5962D2619";
const AVAX_SUSDS_OFT = "0x7297D4811f088FC26bC5475681405B99b41E1FF9";
const AVAX_USDS = "0x86Ff09db814ac346a7C6FE2Cd648F27706D1D470";
const AVAX_SUSDS = "0xb94D9613C7aAB11E548a327154Cc80eCa911B5c1";

// Arbitrum gateway events carry the L1 token address; map to the Arbitrum-side
// tokens so amounts are priced on the chain the events are queried on.
const arbitrumTokenMap = {
  [L1_USDS]: ARBITRUM_USDS,
  [L1_SUSDS]: ARBITRUM_SUSDS,
};

const opDepositParams = (bridge: string): PartialContractEventParams => ({
  target: bridge,
  topic: "ERC20BridgeInitiated(address,address,address,address,uint256,bytes)",
  abi: [
    "event ERC20BridgeInitiated(address indexed localToken, address indexed remoteToken, address indexed from, address to, uint256 amount, bytes extraData)",
  ],
  logKeys: {
    blockNumber: "blockNumber",
    txHash: "transactionHash",
  },
  argKeys: {
    from: "from",
    amount: "amount",
    token: "localToken",
  },
  fixedEventData: {
    to: bridge,
  },
  isDeposit: true,
});

const opWithdrawParams = (bridge: string): PartialContractEventParams => ({
  target: bridge,
  topic: "ERC20BridgeFinalized(address,address,address,address,uint256,bytes)",
  abi: [
    "event ERC20BridgeFinalized(address indexed localToken, address indexed remoteToken, address indexed from, address to, uint256 amount, bytes extraData)",
  ],
  logKeys: {
    blockNumber: "blockNumber",
    txHash: "transactionHash",
  },
  argKeys: {
    to: "to",
    amount: "amount",
    token: "localToken",
  },
  fixedEventData: {
    from: bridge,
  },
  isDeposit: false,
});

const arbitrumL1DepositParams: PartialContractEventParams = {
  target: ARBITRUM_L1_GATEWAY,
  topic: "DepositInitiated(address,address,address,uint256,uint256)",
  abi: [
    "event DepositInitiated(address l1Token, address indexed _from, address indexed _to, uint256 indexed _sequenceNumber, uint256 _amount)",
  ],
  logKeys: {
    blockNumber: "blockNumber",
    txHash: "transactionHash",
  },
  argKeys: {
    from: "_from",
    amount: "_amount",
    token: "l1Token",
  },
  fixedEventData: {
    to: ARBITRUM_L1_GATEWAY,
  },
  isDeposit: true,
};

const arbitrumL1WithdrawParams: PartialContractEventParams = {
  target: ARBITRUM_L1_GATEWAY,
  topic: "WithdrawalFinalized(address,address,address,uint256,uint256)",
  abi: [
    "event WithdrawalFinalized(address l1Token, address indexed _from, address indexed _to, uint256 indexed _exitNum, uint256 _amount)",
  ],
  logKeys: {
    blockNumber: "blockNumber",
    txHash: "transactionHash",
  },
  argKeys: {
    to: "_to",
    amount: "_amount",
    token: "l1Token",
  },
  fixedEventData: {
    from: ARBITRUM_L1_GATEWAY,
  },
  isDeposit: false,
};

const arbitrumL2DepositParams: PartialContractEventParams = {
  target: ARBITRUM_L2_GATEWAY,
  topic: "WithdrawalInitiated(address,address,address,uint256,uint256,uint256)",
  abi: [
    "event WithdrawalInitiated(address l1Token, address indexed _from, address indexed _to, uint256 indexed _l2ToL1Id, uint256 _exitNum, uint256 _amount)",
  ],
  logKeys: {
    blockNumber: "blockNumber",
    txHash: "transactionHash",
  },
  argKeys: {
    from: "_from",
    amount: "_amount",
    token: "l1Token",
  },
  mapTokens: arbitrumTokenMap,
  fixedEventData: {
    to: ARBITRUM_L2_GATEWAY,
  },
  isDeposit: true,
};

const arbitrumL2WithdrawParams: PartialContractEventParams = {
  target: ARBITRUM_L2_GATEWAY,
  topic: "DepositFinalized(address,address,address,uint256)",
  abi: [
    "event DepositFinalized(address indexed l1Token, address indexed _from, address indexed _to, uint256 _amount)",
  ],
  logKeys: {
    blockNumber: "blockNumber",
    txHash: "transactionHash",
  },
  argKeys: {
    to: "_to",
    amount: "_amount",
    token: "l1Token",
  },
  mapTokens: arbitrumTokenMap,
  fixedEventData: {
    from: ARBITRUM_L2_GATEWAY,
  },
  isDeposit: false,
};

const oftSentParams = (oftAdapter: string, token: string): PartialContractEventParams => ({
  target: oftAdapter,
  topic: "OFTSent(bytes32,uint32,address,uint256,uint256)",
  abi: [
    "event OFTSent(bytes32 indexed guid, uint32 dstEid, address indexed fromAddress, uint256 amountSentLD, uint256 amountReceivedLD)",
  ],
  logKeys: {
    blockNumber: "blockNumber",
    txHash: "transactionHash",
  },
  argKeys: {
    from: "fromAddress",
    amount: "amountSentLD",
  },
  fixedEventData: {
    token: token,
    to: oftAdapter,
  },
  isDeposit: true,
});

const oftReceivedParams = (oftAdapter: string, token: string): PartialContractEventParams => ({
  target: oftAdapter,
  topic: "OFTReceived(bytes32,uint32,address,uint256)",
  abi: [
    "event OFTReceived(bytes32 indexed guid, uint32 srcEid, address indexed toAddress, uint256 amountReceivedLD)",
  ],
  logKeys: {
    blockNumber: "blockNumber",
    txHash: "transactionHash",
  },
  argKeys: {
    to: "toAddress",
    amount: "amountReceivedLD",
  },
  fixedEventData: {
    token: token,
    from: oftAdapter,
  },
  isDeposit: false,
});

const constructEthereumParams = () => {
  const eventParams: PartialContractEventParams[] = [];
  Object.values(opStackBridges).map(({ l1Bridge }) => {
    eventParams.push(opDepositParams(l1Bridge), opWithdrawParams(l1Bridge));
  });
  eventParams.push(
    arbitrumL1DepositParams,
    arbitrumL1WithdrawParams,
    oftSentParams(ETH_USDS_OFT, L1_USDS),
    oftReceivedParams(ETH_USDS_OFT, L1_USDS),
    oftSentParams(ETH_SUSDS_OFT, L1_SUSDS),
    oftReceivedParams(ETH_SUSDS_OFT, L1_SUSDS)
  );
  return async (fromBlock: number, toBlock: number) =>
    getTxDataFromEVMEventLogs("skylink", "ethereum", fromBlock, toBlock, eventParams);
};

const constructOpStackParams = (chain: string) => {
  const { l2Bridge } = opStackBridges[chain];
  const eventParams = [opDepositParams(l2Bridge), opWithdrawParams(l2Bridge)];
  return async (fromBlock: number, toBlock: number) =>
    getTxDataFromEVMEventLogs("skylink", chain as any, fromBlock, toBlock, eventParams);
};

const constructArbitrumParams = () => {
  const eventParams = [arbitrumL2DepositParams, arbitrumL2WithdrawParams];
  return async (fromBlock: number, toBlock: number) =>
    getTxDataFromEVMEventLogs("skylink", "arbitrum", fromBlock, toBlock, eventParams);
};

const constructAvalancheParams = () => {
  const eventParams = [
    oftSentParams(AVAX_USDS_OFT, AVAX_USDS),
    oftReceivedParams(AVAX_USDS_OFT, AVAX_USDS),
    oftSentParams(AVAX_SUSDS_OFT, AVAX_SUSDS),
    oftReceivedParams(AVAX_SUSDS_OFT, AVAX_SUSDS),
  ];
  return async (fromBlock: number, toBlock: number) =>
    getTxDataFromEVMEventLogs("skylink", "avax", fromBlock, toBlock, eventParams);
};

const adapter: BridgeAdapter = {
  ethereum: constructEthereumParams(),
  base: constructOpStackParams("base"),
  optimism: constructOpStackParams("optimism"),
  unichain: constructOpStackParams("unichain"),
  arbitrum: constructArbitrumParams(),
  avalanche: constructAvalancheParams(),
};

export default adapter;
